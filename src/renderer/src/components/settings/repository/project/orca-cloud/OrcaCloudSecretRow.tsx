// One declared secret as Orca Cloud holds it: whether the project (shared) and you (personal) have a
// value, and which scope a workspace would use (the closest wins: this workspace, you, the project).
// Values are write-only: typed once, sent, then dropped from state.
import { useState } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '../../../../ui/button'
import { Input } from '../../../../ui/input'
import { InlineError } from '../../../../ui/inline-error'
import { SettingsBadge } from '../../../form-controls/SettingsFormControls'
import { ProjectKeyValueRow } from '../ProjectKeyValueRow'
import type {
  CloudProjectVariable,
  OrcaCloudProjectVariables
} from '../../../../../../../shared/hosted-sandbox/cloud-project-api'
import { variableBusyKey, type OrcaCloudProjectHost } from './use-orca-cloud-project'

/** The two scopes Project Settings writes; one workspace's value is set from that workspace. */
type EditableScope = 'project' | 'personal'

export function cloudScopeLabel(scope: CloudProjectVariable['workspace'], t: Translate): string {
  switch (scope) {
    case 'project':
      return t('settings.project.orcaCloud.scope.project', 'Project')
    case 'personal':
      return t('settings.project.orcaCloud.scope.personal', 'Personal')
    case 'thread':
      return t('settings.project.orcaCloud.scope.thread', 'This workspace')
    // Saved per repository before projects reached Orca Cloud; still applies beneath the project's.
    case 'repo':
      return t('settings.project.orcaCloud.scope.repoLegacy', 'Project (saved earlier)')
    case 'org':
      return t('settings.project.orcaCloud.scope.team', 'Team')
    case null:
      return t('settings.project.orcaCloud.scope.none', 'Not set')
  }
}

export function canWriteScopes(
  variables: OrcaCloudProjectVariables
): Record<EditableScope, boolean> {
  return {
    project: variables.canWrite?.project ?? variables.canWriteProject,
    personal: variables.canWrite?.personal ?? false
  }
}

function hasIn(variable: CloudProjectVariable | undefined, scope: EditableScope): boolean {
  if (!variable) {
    return false
  }
  // A value saved under the repository before projects counts as the project's: it applies the same way.
  return scope === 'project' ? variable.has.project || variable.has.repo : variable.has.personal
}

export function OrcaCloudSecretRow({
  name,
  variable,
  canWrite,
  host
}: {
  name: string
  /** Undefined until Orca Cloud has the name (the desktop syncs declarations a moment after an edit). */
  variable: CloudProjectVariable | undefined
  canWrite: Record<EditableScope, boolean>
  host: OrcaCloudProjectHost
}): React.JSX.Element {
  const t = useTranslate()
  const [editing, setEditing] = useState<EditableScope | null>(null)
  const [draft, setDraft] = useState('')
  const [rowError, setRowError] = useState<string | null>(null)
  const close = (): void => {
    setEditing(null)
    setDraft('')
  }
  const save = async (scope: EditableScope): Promise<void> => {
    const value = draft
    // Never kept beyond the call, success or not.
    setDraft('')
    const failed = await host.setVariable(name, value, { scope })
    setRowError(failed?.message ?? null)
    if (!failed) {
      setEditing(null)
    }
  }
  const scopeButton = (scope: EditableScope): React.JSX.Element | null => {
    if (!canWrite[scope] || editing) {
      return null
    }
    const has = hasIn(variable, scope)
    return (
      <Button
        type="button"
        size="xs"
        variant={has ? 'ghost' : 'outline'}
        onClick={() => {
          setEditing(scope)
          setRowError(null)
        }}
      >
        {scope === 'project'
          ? has
            ? t('settings.project.orcaCloud.replaceShared', 'Replace shared value')
            : t('settings.project.orcaCloud.setShared', 'Set shared value')
          : has
            ? t('settings.project.orcaCloud.replaceMine', 'Replace my value')
            : t('settings.project.orcaCloud.setMine', 'Set my value')}
      </Button>
    )
  }
  return (
    <ProjectKeyValueRow
      label={
        <span className="truncate font-mono text-sm text-foreground" title={name}>
          {name}
        </span>
      }
      value={
        variable ? (
          <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <SettingsBadge tone={hasIn(variable, 'project') ? 'accent' : 'muted'}>
              {hasIn(variable, 'project')
                ? t('settings.project.orcaCloud.sharedSet', 'Shared value')
                : t('settings.project.orcaCloud.sharedUnset', 'No shared value')}
            </SettingsBadge>
            {variable.has.personal ? (
              <SettingsBadge tone="accent">
                {t('settings.project.orcaCloud.mineSet', 'Your value')}
              </SettingsBadge>
            ) : null}
            <span className="truncate">
              {t('settings.project.orcaCloud.workspaceUses', 'Workspaces use: {{scope}}', {
                scope: cloudScopeLabel(variable.workspace, t)
              })}
            </span>
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">
            {t('settings.project.orcaCloud.notSyncedYet', 'Not in Orca Cloud yet')}
          </span>
        )
      }
      actions={
        variable ? (
          <>
            {scopeButton('project')}
            {scopeButton('personal')}
          </>
        ) : null
      }
      below={
        editing ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              void save(editing)
            }}
          >
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={
                editing === 'project'
                  ? t('settings.project.orcaCloud.sharedPlaceholder', 'Shared value')
                  : t('settings.project.orcaCloud.minePlaceholder', 'Your value')
              }
              aria-label={t('settings.project.orcaCloud.valueFor', 'Value for {{name}}', { name })}
              variant="code"
              className="h-7 flex-1"
            />
            <Button
              type="submit"
              size="xs"
              disabled={
                host.busy === variableBusyKey('set', name, { scope: editing }) || draft.length === 0
              }
            >
              {t('common.save', 'Save')}
            </Button>
            {/* Removes only this scope's value. A value saved earlier per repository is not offered
                here: it is managed in Settings → Orca Cloud secrets, where it was set. */}
            {(editing === 'project' ? variable?.has.project : variable?.has.personal) ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={host.busy === variableBusyKey('remove', name, { scope: editing })}
                onClick={() => {
                  close()
                  void host.removeVariable(name, { scope: editing })
                }}
              >
                {t('settings.project.orcaCloud.removeValue', 'Remove value')}
              </Button>
            ) : null}
            <Button type="button" size="xs" variant="ghost" onClick={close}>
              {t('common.cancel', 'Cancel')}
            </Button>
          </form>
        ) : rowError ? (
          <InlineError title={rowError} layout="line" />
        ) : null
      }
    />
  )
}
