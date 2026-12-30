import { useCallback, useEffect, useMemo, useState } from 'react'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { getTerminalQuickCommandScope } from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { createTerminalQuickCommandDraft } from '@/components/terminal-quick-commands/terminal-quick-command-dialog-draft'
import { TerminalQuickCommandDialog } from '@/components/terminal-quick-commands/TerminalQuickCommandDialog'
import { searchTerminalQuickCommands } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-search'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { listedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getTerminalQuickCommandHostPromptMaxLength } from '@/lib/terminal/quick-commands/terminal-quick-command-host-prompt-limit'
import { Button } from '../../ui/button'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { getSettingOwnershipSummary } from '../page/setting-ownership'
import { useTranslate } from '@/i18n/use-translate'
import { QuickCommandsList } from './QuickCommandsList'
import { QuickCommandsToolbar } from './QuickCommandsToolbar'
import { QUICK_COMMANDS_SETTINGS_TARGET_ID } from './quick-commands-search'
import { GLOBAL_SCOPE_KEY } from './QuickCommandsScopeFilter'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  getTerminalQuickCommandHostOptions,
  shouldShowTerminalQuickCommandHostOwnership
} from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { appStoreActions } from '@/store/actions'
import type { RuntimeTerminalQuickCommands } from '@/store/terminals/quick-commands/terminal-quick-command-hosts'

type QuickCommandsPaneProps = {
  settings: GlobalSettings
  addCommandIntentSignal?: number
}

type EditorState = {
  mode: 'add' | 'edit'
  command: TerminalQuickCommand
  pairingRevision: number | undefined
  hostId: ExecutionHostId
}

export function shouldOpenQuickCommandAddIntent(
  addCommandIntentSignal: number | undefined,
  consumedAddIntentSignal: number
): boolean {
  return Boolean(addCommandIntentSignal && consumedAddIntentSignal !== addCommandIntentSignal)
}

export function getAvailableQuickCommandHostId(
  selectedHostId: ExecutionHostId,
  hostOptions: readonly { id: ExecutionHostId }[]
): ExecutionHostId {
  return hostOptions.some((host) => host.id === selectedHostId)
    ? selectedHostId
    : LOCAL_EXECUTION_HOST_ID
}

function canSaveRuntimeQuickCommand(
  entry: { connectionGeneration: number; ready: boolean; supported: boolean | null } | undefined,
  connectionGeneration: number
): boolean {
  return (
    entry?.connectionGeneration === connectionGeneration && entry.ready && entry.supported === true
  )
}

export function shouldShowQuickCommandsRefreshError(
  commandsAreCurrent: boolean,
  runtimeCommands: { error: string | null; ready: boolean } | undefined
): boolean {
  return commandsAreCurrent && runtimeCommands?.ready === true && Boolean(runtimeCommands.error)
}

function getQuickCommandSaveNotice(
  commandsAreCurrent: boolean,
  commands: RuntimeTerminalQuickCommands | undefined,
  labels: { unsupported: string; failed: string; loading: string }
): { label: string; canRetry: boolean } {
  const canRetry = commandsAreCurrent && Boolean(commands?.error)
  const unsupported = commandsAreCurrent && commands?.supported === false
  return {
    label: unsupported ? labels.unsupported : canRetry ? labels.failed : labels.loading,
    canRetry
  }
}

async function saveQuickCommand(editor: EditorState, next: TerminalQuickCommand): Promise<boolean> {
  const host = parseExecutionHostId(editor.hostId)
  if (host?.kind !== 'runtime') {
    appStoreActions.recordFeatureInteraction('quick-commands')
    return await appStoreActions.upsertTerminalQuickCommand(editor.hostId, next)
  }
  const state = useAppStore.getState()
  const environment = state.runtimeEnvironments.find((entry) => entry.id === host.environmentId)
  const connectionGeneration = getRuntimeEnvironmentConnectionGeneration(host.environmentId)
  if (
    !environment ||
    listedRuntimeEnvironmentRevision(environment, host.environmentId) !== editor.pairingRevision ||
    !canSaveRuntimeQuickCommand(
      state.runtimeTerminalQuickCommands.get(host.environmentId),
      connectionGeneration
    )
  ) {
    return false
  }
  appStoreActions.recordFeatureInteraction('quick-commands')
  return await appStoreActions.upsertTerminalQuickCommand(editor.hostId, next, {
    connectionGeneration,
    expectedEnvironmentPairingRevision: editor.pairingRevision
  })
}

export function QuickCommandsPane({
  settings,
  addCommandIntentSignal
}: QuickCommandsPaneProps): React.JSX.Element {
  const t = useTranslate()
  const repos = useUserManagedRepos()
  const activeRepoId = useAppStoreKey('activeRepoId')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatuses = useRuntimeStatusByEnvironmentId()
  const runtimeCommands = useAppStoreKey('runtimeTerminalQuickCommands')
  const loadRuntimeCommands = appStoreActions.loadRuntimeTerminalQuickCommands
  const ownership = getSettingOwnershipSummary('terminalQuickCommands', t)
  const confirm = useConfirmationDialog()
  const [selectedHostId, setSelectedHostId] = useState<ExecutionHostId>(LOCAL_EXECUTION_HOST_ID)
  const selectedHost = parseExecutionHostId(selectedHostId)
  const selectedEnvironmentId = selectedHost?.kind === 'runtime' ? selectedHost.environmentId : null
  const selectedPairingRevision = selectedEnvironmentId
    ? listedRuntimeEnvironmentRevision(
        runtimeEnvironments.find((environment) => environment.id === selectedEnvironmentId),
        selectedEnvironmentId
      )
    : undefined
  const selectedRuntimeConnectionGeneration = selectedEnvironmentId
    ? (runtimeStatuses.get(selectedEnvironmentId)?.connectionGeneration ??
      getRuntimeEnvironmentConnectionGeneration(selectedEnvironmentId))
    : 0
  const selectedRuntimeCommands = selectedEnvironmentId
    ? runtimeCommands.get(selectedEnvironmentId)
    : undefined
  const selectedRuntimeCommandsAreCurrent =
    selectedRuntimeCommands?.connectionGeneration === selectedRuntimeConnectionGeneration
  const commands = selectedEnvironmentId
    ? selectedRuntimeCommandsAreCurrent
      ? (selectedRuntimeCommands?.commands ?? [])
      : []
    : (settings.terminalQuickCommands ?? [])
  const canManageSelectedHost =
    !selectedEnvironmentId ||
    canSaveRuntimeQuickCommand(selectedRuntimeCommands, selectedRuntimeConnectionGeneration)

  useEffect(() => {
    if (selectedEnvironmentId) {
      void loadRuntimeCommands(selectedEnvironmentId, { force: true })
    }
  }, [loadRuntimeCommands, selectedEnvironmentId, selectedRuntimeConnectionGeneration])

  const hostOptions = getTerminalQuickCommandHostOptions(settings, runtimeEnvironments)

  const [editor, setEditor] = useState<EditorState | null>(null)
  const [consumedAddIntentSignal, setConsumedAddIntentSignal] = useState(0)
  // Null means sticky All so newly added repos appear automatically, matching Tasks filtering.
  const [scopeSelection, setScopeSelection] = useState<ReadonlySet<string> | null>(null)
  const [scopePopoverOpen, setScopePopoverOpen] = useState(false)
  const [query, setQuery] = useState('')

  const availableHostId = getAvailableQuickCommandHostId(selectedHostId, hostOptions)
  if (availableHostId !== selectedHostId) {
    setSelectedHostId(availableHostId)
    setScopeSelection(null)
  }
  if (
    editor &&
    (editor.hostId !== availableHostId || editor.pairingRevision !== selectedPairingRevision)
  ) {
    setEditor(null)
  }

  const hostRepos = useMemo(
    () =>
      selectedEnvironmentId
        ? repos.filter((repo) => getRepoExecutionHostId(repo) === selectedHostId)
        : repos,
    [repos, selectedEnvironmentId, selectedHostId]
  )
  const repoById = useMemo(() => new Map(hostRepos.map((repo) => [repo.id, repo])), [hostRepos])

  const allScopeKeys = useMemo(
    () => new Set<string>([GLOBAL_SCOPE_KEY, ...hostRepos.map((repo) => repo.id)]),
    [hostRepos]
  )
  const effectiveSelection: ReadonlySet<string> = scopeSelection ?? allScopeKeys
  const showAll = scopeSelection === null

  const scopedCommands = commands.filter((command) => {
    const scope = getTerminalQuickCommandScope(command)
    if (showAll) {
      return true
    }
    if (scope.type === 'global') {
      return effectiveSelection.has(GLOBAL_SCOPE_KEY)
    }
    return effectiveSelection.has(scope.repoId)
  })
  const visibleCommands = searchTerminalQuickCommands(scopedCommands, query)

  const createDraftForCurrentFilter = useCallback((): TerminalQuickCommand => {
    // Create in a sole selected repo/global scope; otherwise prefer the active repo, then global.
    if (!showAll) {
      const selectedRepoIds = [...effectiveSelection].filter((key) => key !== GLOBAL_SCOPE_KEY)
      if (selectedRepoIds.length === 1 && !effectiveSelection.has(GLOBAL_SCOPE_KEY)) {
        return createTerminalQuickCommandDraft({ type: 'repo', repoId: selectedRepoIds[0] })
      }
      if (selectedRepoIds.length === 0 && effectiveSelection.has(GLOBAL_SCOPE_KEY)) {
        return createTerminalQuickCommandDraft({ type: 'global' })
      }
    }
    if (activeRepoId && repoById.has(activeRepoId)) {
      return createTerminalQuickCommandDraft({ type: 'repo', repoId: activeRepoId })
    }
    return createTerminalQuickCommandDraft({ type: 'global' })
  }, [activeRepoId, effectiveSelection, repoById, showAll])

  const openEditor = (mode: EditorState['mode'], command: TerminalQuickCommand): void =>
    setEditor({ mode, command, pairingRevision: selectedPairingRevision, hostId: selectedHostId })

  const intentSignal = addCommandIntentSignal
  if (
    typeof intentSignal === 'number' &&
    shouldOpenQuickCommandAddIntent(intentSignal, consumedAddIntentSignal)
  ) {
    // Consume deep-link add intent before paint so the editor opens without a pane-only flash.
    setConsumedAddIntentSignal(intentSignal)
    openEditor('add', createDraftForCurrentFilter())
  }

  const toggleScope = (key: string): void => {
    const current = new Set(effectiveSelection)
    if (current.has(key)) {
      // Keep at least one scope; an empty set would hide every command without explanation.
      if (current.size <= 1) {
        return
      }
      current.delete(key)
    } else {
      current.add(key)
    }
    setScopeSelection(current.size === allScopeKeys.size ? null : current)
  }

  const handleSelectAll = (): void => {
    if (showAll) {
      // Match Tasks: clicking active All collapses to Global instead of an empty set.
      setScopeSelection(new Set([GLOBAL_SCOPE_KEY]))
      return
    }
    setScopeSelection(null)
  }

  const removeCommand = async (command: TerminalQuickCommand): Promise<void> => {
    const confirmed = await confirm({
      title: t('common.delete', 'Delete'),
      description: [
        command.label || t('auto.components.settings.QuickCommandsPane.untitled', 'Untitled'),
        t(
          'auto.components.settings.QuickCommandsPane.3d9dc558e8',
          'This quick command will be removed from your saved list.'
        )
      ].join('\n'),
      confirmLabel: t('auto.components.settings.QuickCommandsPane.ec1ed99e70', 'Delete'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    void useAppStore.getState().deleteTerminalQuickCommand(selectedHostId, command.id)
  }

  const openAddDialog = (): void => openEditor('add', createDraftForCurrentFilter())
  const loadFailedLabel = t(
    'auto.components.settings.QuickCommandsPane.f2bf411640',
    'Could not load commands from this host.'
  )
  const loadingLabel = t(
    'auto.components.settings.QuickCommandsPane.601d6af51f',
    'Loading commands…'
  )
  const unsupportedLabel = t(
    'auto.components.settings.QuickCommandsPane.d59bd333c3',
    'Update this Orca server to manage its quick commands.'
  )
  const saveNotice = getQuickCommandSaveNotice(
    selectedRuntimeCommandsAreCurrent,
    selectedRuntimeCommands,
    { unsupported: unsupportedLabel, failed: loadFailedLabel, loading: loadingLabel }
  )

  return (
    <div id={QUICK_COMMANDS_SETTINGS_TARGET_ID} className="space-y-4">
      {shouldShowTerminalQuickCommandHostOwnership(hostOptions) ? (
        <p className="text-xs text-muted-foreground">{ownership.description}</p>
      ) : null}

      <QuickCommandsToolbar
        query={query}
        setQuery={setQuery}
        hostOptions={hostOptions}
        showHostSelect={shouldShowTerminalQuickCommandHostOwnership(hostOptions)}
        selectedHostId={selectedHostId}
        onHostChange={(hostId) => {
          setSelectedHostId(hostId)
          setScopeSelection(null)
        }}
        canAdd={canManageSelectedHost}
        onAdd={openAddDialog}
        repos={hostRepos}
        effectiveSelection={effectiveSelection}
        showAll={showAll}
        scopePopoverOpen={scopePopoverOpen}
        setScopePopoverOpen={setScopePopoverOpen}
        handleSelectAll={handleSelectAll}
        toggleScope={toggleScope}
      />

      {selectedRuntimeCommandsAreCurrent && selectedRuntimeCommands?.supported === false ? (
        <div className="px-3 py-6 text-sm text-muted-foreground">{unsupportedLabel}</div>
      ) : selectedRuntimeCommandsAreCurrent &&
        selectedRuntimeCommands?.error &&
        !selectedRuntimeCommands.ready ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-3">
          <span className="text-sm text-muted-foreground">{loadFailedLabel}</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() =>
              selectedEnvironmentId &&
              void loadRuntimeCommands(selectedEnvironmentId, { force: true })
            }
          >
            {t('auto.components.settings.QuickCommandsPane.7ecfee5b8e', 'Retry')}
          </Button>
        </div>
      ) : selectedEnvironmentId &&
        (!selectedRuntimeCommandsAreCurrent ||
          (selectedRuntimeCommands?.loading && !selectedRuntimeCommands.ready)) ? (
        <div className="px-3 py-6 text-sm text-muted-foreground">{loadingLabel}</div>
      ) : (
        <>
          {shouldShowQuickCommandsRefreshError(
            selectedRuntimeCommandsAreCurrent,
            selectedRuntimeCommands
          ) ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-3">
              <span className="text-sm text-muted-foreground">
                {t(
                  'auto.components.settings.QuickCommandsPane.923ba89646',
                  'Could not refresh commands from this host. Showing the last loaded commands.'
                )}
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() =>
                  selectedEnvironmentId &&
                  void loadRuntimeCommands(selectedEnvironmentId, { force: true })
                }
              >
                {t('auto.components.settings.QuickCommandsPane.7ecfee5b8e', 'Retry')}
              </Button>
            </div>
          ) : null}
          <QuickCommandsList
            commands={commands}
            visibleCommands={visibleCommands}
            hasQuery={query.trim().length > 0}
            repoById={repoById}
            onEdit={(command) => openEditor('edit', command)}
            onRemove={(command) => void removeCommand(command)}
          />
        </>
      )}

      {editor !== null ? (
        <TerminalQuickCommandDialog
          key={editor.command.id}
          open
          mode={editor.mode}
          command={editor.command}
          hostId={editor.hostId}
          repos={hostRepos}
          defaultAdvancedOpen
          agentPromptMaxLength={getTerminalQuickCommandHostPromptMaxLength(
            runtimeStatuses,
            editor.hostId
          )}
          saveUnavailable={
            selectedEnvironmentId && !canManageSelectedHost ? (
              <div className="flex items-center gap-3 px-4 pt-3 text-sm text-muted-foreground">
                <span role="status">{saveNotice.label}</span>
                {saveNotice.canRetry ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void loadRuntimeCommands(selectedEnvironmentId, { force: true })}
                  >
                    {t('auto.components.settings.QuickCommandsPane.7ecfee5b8e', 'Retry')}
                  </Button>
                ) : null}
              </div>
            ) : undefined
          }
          onOpenChange={(open) =>
            !open && setEditor((current) => (current === editor ? null : current))
          }
          onSave={(next) => saveQuickCommand(editor, next)}
        />
      ) : null}
    </div>
  )
}
