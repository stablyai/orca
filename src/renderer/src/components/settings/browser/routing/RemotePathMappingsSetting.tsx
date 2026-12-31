import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Pencil, Plus, Trash2 } from 'lucide-react'
import {
  canonicalExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import {
  REMOTE_PATH_MAPPINGS_MAX,
  type RemotePathMapping
} from '#shared/file-access/remote-path-mapping'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { HostComboboxOption } from '@/components/host-picker/HostCombobox'
import { BROWSER_REMOTE_PATH_MAPPINGS_SETTINGS_TARGET_ID } from '@/components/settings/navigation/settings-navigation-types'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsBadge } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { RemotePathMappingForm, type RemotePathMappingDraft } from './RemotePathMappingForm'
import {
  beginRemotePathMappingDraftSave,
  completeRemotePathMappingDraftSave,
  createRemotePathMappingWriteQueue,
  openRemotePathMappingDraftSession,
  type RemotePathMappingDraftSession
} from './remote-path-mapping-writes'
import {
  getRemotePathMappingsDescription,
  getRemotePathMappingsSearchEntry,
  getRemotePathMappingsTitle
} from './remote-path-mappings-search'

type RemotePathMappingsSettingProps = {
  settings: Pick<GlobalSettings, 'remotePathMappings' | 'hostSettingOverrides'>
}

const EMPTY_MAPPINGS: readonly RemotePathMapping[] = []

async function persistRemotePathMapping(
  enqueue: (
    mutate: (current: readonly RemotePathMapping[]) => readonly RemotePathMapping[]
  ) => Promise<RemotePathMapping[]>,
  saved: RemotePathMapping
): Promise<boolean> {
  try {
    await enqueue((current) => {
      const exists = current.some((entry) => entry.id === saved.id)
      return exists
        ? current.map((entry) => (entry.id === saved.id ? saved : entry))
        : [...current, saved]
    })
    return true
  } catch {
    return false
  }
}

function createEmptyDraft(defaultHostId: string): RemotePathMappingDraft {
  return {
    id: createNonSecureContextUuid(),
    hostId: defaultHostId,
    hostPrefix: '',
    localPrefix: '',
    openLocallyByDefault: false
  }
}

function createEditDraft(mapping: RemotePathMapping): RemotePathMappingDraft {
  return {
    id: mapping.id,
    hostId: canonicalExecutionHostId(mapping.hostId) ?? mapping.hostId,
    hostPrefix: mapping.hostPrefix,
    localPrefix: mapping.localPrefix,
    openLocallyByDefault: mapping.openLocallyByDefault === true
  }
}

function toggleMappingDefault(
  current: readonly RemotePathMapping[],
  id: string,
  checked: boolean
): RemotePathMapping[] {
  return current.map((entry) =>
    entry.id === id
      ? {
          id: entry.id,
          hostId: entry.hostId,
          hostPrefix: entry.hostPrefix,
          localPrefix: entry.localPrefix,
          ...(checked ? { openLocallyByDefault: true } : {})
        }
      : entry
  )
}

function buildRemoteHostOptions({
  settings,
  runtimeEnvironments,
  sshTargetLabels,
  mappings,
  t
}: {
  settings: Pick<GlobalSettings, 'hostSettingOverrides'>
  runtimeEnvironments: readonly PublicKnownRuntimeEnvironment[]
  sshTargetLabels: ReadonlyMap<string, string>
  mappings: readonly RemotePathMapping[]
  t: Translate
}): HostComboboxOption[] {
  const labelOverrides = getHostDisplayLabelOverrides(settings)
  const options: HostComboboxOption[] = []
  const seen = new Set<string>()
  const remoteServerDetail = t(
    'settings.browser.remotePathMappings.remoteServerDetail',
    'Remote server'
  )
  const sshDetail = t('settings.browser.remotePathMappings.sshDetail', 'SSH')

  for (const environment of runtimeEnvironments) {
    const hostId = toRuntimeExecutionHostId(environment.id)
    if (!seen.has(hostId)) {
      seen.add(hostId)
      options.push({
        id: hostId,
        label: labelOverrides.get(hostId) ?? environment.name,
        detail: remoteServerDetail
      })
    }
  }

  for (const [targetId, label] of sshTargetLabels) {
    const hostId = toSshExecutionHostId(targetId)
    if (!seen.has(hostId)) {
      seen.add(hostId)
      options.push({
        id: hostId,
        label: labelOverrides.get(hostId) ?? label,
        detail: sshDetail
      })
    }
  }

  for (const mapping of mappings) {
    const canonical = canonicalExecutionHostId(mapping.hostId) ?? mapping.hostId
    if (!seen.has(canonical)) {
      seen.add(canonical)
      options.push({
        id: canonical,
        label: labelOverrides.get(canonical) ?? canonical
      })
    }
  }

  return options
}

function RemotePathMappingRow({
  mapping,
  hostLabel,
  defaultSwitchLabel,
  editLabel,
  removeLabel,
  defaultBadgeLabel,
  disableEdit,
  onToggleDefault,
  onEdit,
  onRemove
}: {
  mapping: RemotePathMapping
  hostLabel: string
  defaultSwitchLabel: string
  editLabel: string
  removeLabel: string
  defaultBadgeLabel: string
  disableEdit: boolean
  onToggleDefault: (checked: boolean) => void
  onEdit: () => void
  onRemove: () => void
}): React.JSX.Element {
  return (
    <div data-settings-row="" className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <SettingsBadge tone="neutral">{hostLabel}</SettingsBadge>
            {mapping.openLocallyByDefault ? (
              <SettingsBadge tone="accent">{defaultBadgeLabel}</SettingsBadge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs text-muted-foreground">
            <span className="break-all text-foreground">{mapping.hostPrefix}</span>
            <ArrowRight className="size-3 shrink-0" aria-hidden="true" />
            <span className="break-all">{mapping.localPrefix}</span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="flex items-center px-1">
                <Switch
                  checked={mapping.openLocallyByDefault === true}
                  onCheckedChange={onToggleDefault}
                  aria-label={defaultSwitchLabel}
                />
              </div>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {defaultSwitchLabel}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={onEdit}
                disabled={disableEdit}
                aria-label={editLabel}
              >
                <Pencil className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {editLabel}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={onRemove}
                aria-label={removeLabel}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {removeLabel}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </div>
  )
}

export function RemotePathMappingsSetting({
  settings
}: RemotePathMappingsSettingProps): React.JSX.Element {
  const t = useTranslate()
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const mappings = settings.remotePathMappings ?? EMPTY_MAPPINGS
  const nextDraftTokenRef = useRef(0)
  const [draftSession, setDraftSession] =
    useState<RemotePathMappingDraftSession<RemotePathMappingDraft> | null>(null)
  const [listSaveError, setListSaveError] = useState<string | null>(null)
  const draft = draftSession?.draft ?? null
  const isSaving = draftSession?.saving === true
  const isAtLimit = mappings.length >= REMOTE_PATH_MAPPINGS_MAX
  const [writeQueue] = useState(() =>
    createRemotePathMappingWriteQueue(mappings, (next) =>
      appStoreActions.updateSettingsOrThrow({ remotePathMappings: next })
    )
  )

  useEffect(() => {
    writeQueue.syncExternal(mappings)
  }, [writeQueue, mappings])

  const hostOptions = useMemo<HostComboboxOption[]>(
    () => buildRemoteHostOptions({ settings, runtimeEnvironments, sshTargetLabels, mappings, t }),
    [mappings, runtimeEnvironments, settings, sshTargetLabels, t]
  )

  const hostLabelById = useMemo(
    () => new Map<string, string>(hostOptions.map((option) => [option.id, option.label])),
    [hostOptions]
  )

  const saveFailedMessage = t(
    'settings.browser.remotePathMappings.errorSaveFailed',
    'Failed to save remote path mapping.'
  )

  const handleSave = async (saved: RemotePathMapping): Promise<void> => {
    if (!draftSession) {
      return
    }
    const submittedToken = draftSession.token
    setListSaveError(null)
    setDraftSession((current) => beginRemotePathMappingDraftSave(current, submittedToken))
    const savedOk = await persistRemotePathMapping(writeQueue.enqueue, saved)
    setDraftSession((current) =>
      completeRemotePathMappingDraftSave(current, submittedToken, savedOk, saveFailedMessage)
    )
  }

  const handleToggleDefault = (id: string, checked: boolean): void => {
    setListSaveError(null)
    void writeQueue
      .enqueue((current) => toggleMappingDefault(current, id, checked))
      .catch(() => setListSaveError(saveFailedMessage))
  }

  const handleRemove = (id: string): void => {
    setListSaveError(null)
    void writeQueue
      .enqueue((current) => current.filter((entry) => entry.id !== id))
      .then(() => {
        setDraftSession((current) => (current?.draft.id === id ? null : current))
      })
      .catch(() => setListSaveError(saveFailedMessage))
  }

  const handleStartAdd = (): void => {
    if (isAtLimit || isSaving) {
      return
    }
    setListSaveError(null)
    nextDraftTokenRef.current += 1
    setDraftSession(
      openRemotePathMappingDraftSession(
        nextDraftTokenRef.current,
        createEmptyDraft(hostOptions.length === 1 ? (hostOptions[0]?.id ?? '') : '')
      )
    )
  }

  const handleStartEdit = (mapping: RemotePathMapping): void => {
    if (isSaving) {
      return
    }
    setListSaveError(null)
    nextDraftTokenRef.current += 1
    setDraftSession(
      openRemotePathMappingDraftSession(nextDraftTokenRef.current, createEditDraft(mapping))
    )
  }

  const handleCancelDraft = (): void => {
    setListSaveError(null)
    setDraftSession(null)
  }

  const title = getRemotePathMappingsTitle(t)
  const description = getRemotePathMappingsDescription(t)
  const searchEntry = getRemotePathMappingsSearchEntry()
  const isEditingExisting = draft !== null && mappings.some((entry) => entry.id === draft.id)
  const editLabel = t('settings.browser.remotePathMappings.editMapping', 'Edit mapping')
  const removeLabel = t('settings.browser.remotePathMappings.removeMapping', 'Remove mapping')
  const defaultBadgeLabel = t('settings.browser.remotePathMappings.defaultBadge', 'Default')
  const defaultSwitchLabel = t(
    'settings.browser.remotePathMappings.openLocallyByDefault',
    'Open locally by default'
  )

  const formatHostLabel = (hostId: ExecutionHostId): string => {
    const canonical = canonicalExecutionHostId(hostId) ?? hostId
    return hostLabelById.get(canonical) ?? canonical
  }

  return (
    <SearchableSetting
      id={BROWSER_REMOTE_PATH_MAPPINGS_SETTINGS_TARGET_ID}
      title={title}
      description={description}
      keywords={searchEntry.keywords}
    >
      <SettingsGroup
        title={title}
        description={description}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleStartAdd}
            disabled={isAtLimit || isSaving || (draft !== null && !isEditingExisting)}
          >
            <Plus className="size-3.5" />
            {t('settings.browser.remotePathMappings.addMapping', 'Add mapping')}
          </Button>
        }
      >
        {mappings.length === 0 && draft === null ? (
          <div data-settings-row="" className="py-3.5">
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.browser.remotePathMappings.emptyState',
                'No remote path mappings yet. Add a mapping for a synced folder such as Google Drive, Dropbox, or OneDrive.'
              )}
            </p>
          </div>
        ) : null}

        {mappings.map((mapping) =>
          draftSession && draft?.id === mapping.id ? (
            <RemotePathMappingForm
              key={draftSession.token}
              initialDraft={draft}
              hostOptions={hostOptions}
              isSaving={isSaving}
              saveError={draftSession.error}
              onSave={handleSave}
              onCancel={handleCancelDraft}
            />
          ) : (
            <RemotePathMappingRow
              key={mapping.id}
              mapping={mapping}
              hostLabel={formatHostLabel(mapping.hostId)}
              defaultSwitchLabel={defaultSwitchLabel}
              editLabel={editLabel}
              removeLabel={removeLabel}
              defaultBadgeLabel={defaultBadgeLabel}
              disableEdit={isSaving}
              onToggleDefault={(checked) => handleToggleDefault(mapping.id, checked)}
              onEdit={() => handleStartEdit(mapping)}
              onRemove={() => handleRemove(mapping.id)}
            />
          )
        )}

        {draftSession && draft !== null && !isEditingExisting ? (
          <RemotePathMappingForm
            key={draftSession.token}
            initialDraft={draft}
            hostOptions={hostOptions}
            isSaving={isSaving}
            saveError={draftSession.error}
            onSave={handleSave}
            onCancel={handleCancelDraft}
          />
        ) : null}

        {listSaveError ? (
          <div data-settings-row="" className="py-2.5">
            <p role="alert" className="text-xs text-destructive">
              {listSaveError}
            </p>
          </div>
        ) : null}
      </SettingsGroup>
    </SearchableSetting>
  )
}
