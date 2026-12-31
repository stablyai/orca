import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Plus, RotateCcw, Settings2 } from 'lucide-react'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  agentPermissionChoices,
  PERMISSION_CHOICE_AGENTS,
  resolveAgentPermission,
  type AgentPermissionChoice,
  type AgentPermissionSettings
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import {
  applyProjectAgentPermission,
  removeProjectAgentPermission,
  type AgentPermissionScopeOverride
} from '#shared/agent-launch/permissions/agent-permission-scopes'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import {
  hostSupportsScopedPermissions,
  mutateHostAgentLaunchSettings,
  readHostAgentLaunchSettings,
  type AgentLaunchSettingsOwner
} from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import { useChatSettingsOwnPermissions } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import {
  AgentPermissionChoiceItems,
  AgentPermissionChoiceName,
  useShownPermissionChoice
} from '../../agent/launch-settings/AgentPermissionChoiceItems'
import { ScopedAgentPermissionOverridesList } from '../agents/permissions/ScopedAgentPermissionOverridesList'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'

const INHERIT_VALUE = 'inherit'

export function getRepositoryAgentPermissionsSearchEntry(
  repo: Repo,
  t: Translate = translate
): SettingsSearchEntry {
  return {
    title: t('settings.repository.agentPermissions.title', 'Agent permissions'),
    description: t(
      'settings.repository.agentPermissions.description',
      'Override agent permissions for chats and terminals in this project and its worktrees. Stored on the host, never in the repository.'
    ),
    keywords: searchKeywords(
      [
        repo.displayName,
        ['auto.components.settings.agents.search.permission', 'permission'],
        ['auto.components.settings.agents.search.permissions', 'permissions'],
        ['settings.repository.agentPermissions.keywordProject', 'project permissions'],
        ['components.native-chat.composer.permissionFullAccess', 'Full access']
      ],
      t
    )
  }
}

type RemoteState =
  | { kind: 'loading' | 'unsupported' | 'failed' }
  | { kind: 'ready'; settings: AgentPermissionSettings }

function permissionSettingsFromSnapshot(
  agentPermission: NonNullable<
    Awaited<ReturnType<typeof readHostAgentLaunchSettings>>
  >['agentPermission']
): AgentPermissionSettings | null {
  if (!agentPermission) {
    return null
  }
  return {
    agentPermissionDefault: agentPermission.default,
    agentPermissionOverrides: agentPermission.overrides,
    agentPermissionProjects: agentPermission.projects ?? {},
    agentPermissionFolders: agentPermission.folders ?? {}
  }
}

function useRepositoryAgentPermissionsState(repo: Repo) {
  const localSettings = useAppStoreKey('settings')
  const parsedHost = parseExecutionHostId(getRepoExecutionHostId(repo))
  const environmentId = parsedHost?.kind === 'runtime' ? parsedHost.environmentId : null
  const environment = useAppStoreKey('runtimeEnvironments', (environments) =>
    environmentId ? runtimeEnvironmentById(environments, environmentId) : undefined
  )
  const owner = useMemo<AgentLaunchSettingsOwner | null>(
    () =>
      environmentId
        ? {
            environmentId,
            pairingRevision: environment?.pairingRevision ?? environment?.createdAt,
            runtimeId: environment?.runtimeId ?? undefined
          }
        : null,
    [environment?.createdAt, environment?.pairingRevision, environment?.runtimeId, environmentId]
  )

  const [remoteState, setRemoteState] = useState<RemoteState>({ kind: 'loading' })
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  const loadRemote = useCallback(async () => {
    if (!owner) {
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setRemoteState({ kind: 'loading' })
    try {
      const [supported, snapshot] = await Promise.all([
        hostSupportsScopedPermissions(owner),
        readHostAgentLaunchSettings(owner, controller.signal)
      ])
      if (controller.signal.aborted) {
        return
      }
      const settings = supported ? permissionSettingsFromSnapshot(snapshot?.agentPermission) : null
      setRemoteState(settings ? { kind: 'ready', settings } : { kind: 'unsupported' })
    } catch {
      if (!controller.signal.aborted) {
        setRemoteState({ kind: 'failed' })
      }
    }
  }, [owner])

  useEffect(() => {
    if (!owner) {
      return
    }
    void loadRemote()
    return () => abortRef.current?.abort()
  }, [loadRemote, owner])

  const effectiveSettings: AgentPermissionSettings | null = owner
    ? remoteState.kind === 'ready'
      ? remoteState.settings
      : null
    : localSettings

  const applyChange = async (
    choice: AgentPermissionChoice | 'inherit',
    agent?: TuiAgent
  ): Promise<void> => {
    setSaving(true)
    setSaveFailed(false)
    try {
      if (owner) {
        const next = await mutateHostAgentLaunchSettings(owner, {
          type: 'project-permission',
          projectId: repo.id,
          choice,
          ...(agent ? { agent } : {})
        })
        const settings = permissionSettingsFromSnapshot(next.agentPermission)
        if (settings) {
          setRemoteState({ kind: 'ready', settings })
        }
      } else {
        const latest = useAppStore.getState().settings
        if (latest) {
          await appStoreActions.updateSettingsOrThrow(
            applyProjectAgentPermission(latest, repo.id, choice, agent)
          )
        }
      }
    } catch {
      setSaveFailed(true)
    }
    setSaving(false)
  }

  const resetAll = async (): Promise<void> => {
    setSaving(true)
    setSaveFailed(false)
    try {
      if (owner) {
        const next = await mutateHostAgentLaunchSettings(owner, {
          type: 'project-permission-remove',
          projectId: repo.id
        })
        const settings = permissionSettingsFromSnapshot(next.agentPermission)
        if (settings) {
          setRemoteState({ kind: 'ready', settings })
        }
      } else {
        const latest = useAppStore.getState().settings
        if (latest) {
          await appStoreActions.updateSettingsOrThrow(removeProjectAgentPermission(latest, repo.id))
        }
      }
    } catch {
      setSaveFailed(true)
    }
    setSaving(false)
  }

  return {
    owner,
    remoteState,
    effectiveSettings,
    saving,
    saveFailed,
    loadRemote,
    applyChange,
    resetAll
  }
}

function RepositoryAgentPermissionsControls({
  effectiveSettings,
  projectOverride,
  remainingAgents,
  hasAgentOverrides,
  saving,
  onApplyChange
}: {
  effectiveSettings: AgentPermissionSettings | null
  projectOverride: AgentPermissionScopeOverride | undefined
  remainingAgents: readonly TuiAgent[]
  hasAgentOverrides: boolean
  saving: boolean
  onApplyChange: (choice: AgentPermissionChoice | 'inherit', agent?: TuiAgent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const shownChoice = useShownPermissionChoice()
  const chatOwnSupported = useChatSettingsOwnPermissions()
  const ownLabel = t('settings.agents.permissionEachOwn', "Each agent's own settings")
  const inheritLabel = t('settings.repository.agentPermissions.inheritGlobal', 'Inherit global')
  const globalDefault = effectiveSettings?.agentPermissionDefault ?? 'own'

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">
          {t('settings.repository.agentPermissions.projectDefault', 'Project default')}
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={saving}>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={t(
                'settings.repository.agentPermissions.projectDefault',
                'Project default'
              )}
              className="w-56 max-w-full justify-between"
            >
              {projectOverride?.default ? (
                <AgentPermissionChoiceName
                  choice={projectOverride.default}
                  ownLabel={ownLabel}
                  truncate
                />
              ) : (
                <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  <Settings2 className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{inheritLabel}</span>
                </span>
              )}
              <ChevronDown className="size-3 shrink-0" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" collisionPadding={8} className="w-72">
            <DropdownMenuRadioGroup
              value={
                projectOverride?.default
                  ? (shownChoice(projectOverride.default) ?? INHERIT_VALUE)
                  : INHERIT_VALUE
              }
            >
              <DropdownMenuRadioItem
                value={INHERIT_VALUE}
                disabled={saving}
                onSelect={() => onApplyChange('inherit')}
              >
                <div className="min-w-0 py-0.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Settings2 className="size-3.5 shrink-0" aria-hidden />
                    <span>{inheritLabel}</span>
                  </span>
                  <div className="text-xs font-normal text-muted-foreground">
                    <AgentPermissionChoiceName choice={globalDefault} ownLabel={ownLabel} />
                  </div>
                </div>
              </DropdownMenuRadioItem>
              <DropdownMenuSeparator />
              <AgentPermissionChoiceItems
                choices={['ask', 'accept-edits', 'auto', 'full-access', 'own']}
                ownLabel={ownLabel}
                chatOwnSupported={chatOwnSupported}
                disabled={saving}
                onSelect={(choice) => onApplyChange(choice)}
              />
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground">
            {t('settings.repository.agentPermissions.agentOverrides', 'Per-agent overrides')}
          </span>
          {remainingAgents.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild disabled={saving}>
                <Button type="button" variant="outline" size="xs">
                  <Plus className="size-3" />
                  {t('settings.repository.agentPermissions.addAgent', 'Add agent override')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <div className="scrollbar-sleek max-h-64 overflow-y-auto">
                  {remainingAgents.map((agent) => (
                    <DropdownMenuItem
                      key={agent}
                      onSelect={() => {
                        const fallback =
                          projectOverride?.default ??
                          resolveAgentPermission(agent, effectiveSettings).choice
                        const choices = agentPermissionChoices(agent)
                        onApplyChange(choices.includes(fallback) ? fallback : 'ask', agent)
                      }}
                    >
                      {getAgentLabel(agent)}
                    </DropdownMenuItem>
                  ))}
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>

        {!hasAgentOverrides ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.repository.agentPermissions.noAgentOverrides',
              'No per-agent overrides for this project.'
            )}
          </p>
        ) : (
          <ScopedAgentPermissionOverridesList
            overrides={projectOverride?.overrides}
            ownLabel={ownLabel}
            chatOwnSupported={chatOwnSupported}
            disabled={saving}
            removeLabel={(agent) =>
              t(
                'settings.repository.agentPermissions.removeAgentOverride',
                'Remove {{agent}} override',
                { agent }
              )
            }
            onChange={(agent, next) => onApplyChange(next, agent)}
            onRemove={(agent) => onApplyChange('inherit', agent)}
          />
        )}
      </div>
    </div>
  )
}

export function RepositoryAgentPermissionsSection({
  repo,
  forceVisible = false
}: {
  repo: Repo
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const {
    owner,
    remoteState,
    effectiveSettings,
    saving,
    saveFailed,
    loadRemote,
    applyChange,
    resetAll
  } = useRepositoryAgentPermissionsState(repo)

  const entry = getRepositoryAgentPermissionsSearchEntry(repo, t)
  const projectOverride: AgentPermissionScopeOverride | undefined =
    effectiveSettings?.agentPermissionProjects?.[repo.id]
  const remainingAgents = PERMISSION_CHOICE_AGENTS.filter(
    (agent) => projectOverride?.overrides?.[agent] === undefined
  )
  const hasAgentOverrides = PERMISSION_CHOICE_AGENTS.some(
    (agent) => projectOverride?.overrides?.[agent] !== undefined
  )
  const hasAnyOverride = projectOverride?.default !== undefined || hasAgentOverrides

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3"
      forceVisible={forceVisible}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="text-sm font-semibold">{entry.title}</div>
          <p className="text-xs text-muted-foreground">{entry.description}</p>
        </div>
        {hasAnyOverride ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={saving}
            onClick={() => void resetAll()}
          >
            <RotateCcw className="size-3" />
            {t('settings.repository.agentPermissions.resetAll', 'Reset to global')}
          </Button>
        ) : null}
      </div>

      {owner && remoteState.kind === 'loading' ? (
        <p className="text-xs text-muted-foreground">
          {t('settings.repository.agentPermissions.loading', 'Loading host permissions…')}
        </p>
      ) : owner && remoteState.kind === 'unsupported' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.repository.agentPermissions.updateHost',
            'Update Orca on this host to configure per-project agent permissions.'
          )}
        </p>
      ) : owner && remoteState.kind === 'failed' ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>
            {t(
              'settings.repository.agentPermissions.readFailed',
              'Could not read permissions from this host.'
            )}
          </span>
          <Button type="button" variant="ghost" size="xs" onClick={() => void loadRemote()}>
            {t('auto.components.settings.AgentsPane.retryDetection', 'Retry')}
          </Button>
        </div>
      ) : (
        <RepositoryAgentPermissionsControls
          effectiveSettings={effectiveSettings}
          projectOverride={projectOverride}
          remainingAgents={remainingAgents}
          hasAgentOverrides={hasAgentOverrides}
          saving={saving}
          onApplyChange={(choice, agent) => void applyChange(choice, agent)}
        />
      )}

      {saveFailed ? (
        <p role="alert" className="text-xs text-destructive">
          {t('sessionHistory.settings.saveError', 'Could not save. Try again.')}
        </p>
      ) : null}
    </SearchableSetting>
  )
}
