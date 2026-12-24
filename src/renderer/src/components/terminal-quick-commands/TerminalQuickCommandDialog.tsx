import { Button } from '@/components/ui/button'
import { RunConfigurationFields } from './RunConfigurationFields'
import {
  buildRunCommands,
  parseRunConfiguration,
  type RunConfiguration
} from '@/lib/terminal/quick-commands/run-configuration'
import { useSubmitAttempt } from '@/components/ui/field-error'
import { useRef, useState } from 'react'
import type { TerminalQuickCommand } from '../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  getTerminalQuickCommandAction,
  getTerminalQuickCommandScope,
  isTerminalAgentQuickCommand,
  supportsTerminalAgentQuickCommand
} from '../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { folderIdOfSelector } from '../../../../shared/workspace/identity/workspace-scope'
import { getTerminalQuickCommandBodySize } from '../../../../shared/terminal/quick-commands/terminal-quick-command-prompt-limit'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { isSelectAllShortcut } from '@/lib/text-input/focus/editable-target'
import { TerminalQuickCommandActionToggle } from './TerminalQuickCommandActionToggle'
import type { RepoMarkRepo } from '@/components/repo/RepoMark'
import { TerminalQuickCommandAdvancedSection } from './TerminalQuickCommandAdvancedSection'
import { TerminalQuickCommandContentSection } from './TerminalQuickCommandContentSection'
import { TerminalQuickCommandDialogFooter } from './TerminalQuickCommandDialogFooter'
import { TerminalQuickCommandLabelField } from './TerminalQuickCommandLabelField'
import {
  createTerminalQuickCommandDialogDraftMemory,
  switchTerminalQuickCommandDialogAction
} from './terminal-quick-command-dialog-draft'
import { useTranslate } from '@/i18n/use-translate'
import { findFolderWorkspaceRecord } from '@/store/folder-workspaces/folder-workspace-record-index'
import { useAppStoreKey } from '@/store/use-app-store-keys'

type TerminalQuickCommandDialogMode = 'add' | 'edit'

type TerminalQuickCommandDialogProps = {
  open: boolean
  mode: TerminalQuickCommandDialogMode
  command: TerminalQuickCommand
  hostId?: ExecutionHostId
  repos?: readonly (RepoMarkRepo & Pick<Repo, 'path'>)[]
  /** Settings has no ambient workspace to imply scope from, so it opens the
   *  Advanced section up front. In-workspace entry points leave it collapsed. */
  defaultAdvancedOpen?: boolean
  /** An older target host's agent-prompt character cap; `null` (the default) means none. */
  agentPromptMaxLength?: number | null
  onOpenChange: (open: boolean) => void
  /** Resolves whether the save landed; the dialog closes only then, so a refusal keeps the text. */
  onSave: (command: TerminalQuickCommand) => Promise<boolean> | boolean
  /** Lets an opener whose trigger may be gone (a closed menu's row) choose where focus lands on close. */
  onCloseAutoFocus?: (event: Event) => void
}

const EMPTY_REPOS: (RepoMarkRepo & Pick<Repo, 'path'>)[] = []

export function TerminalQuickCommandDialog({
  open,
  mode,
  command,
  hostId,
  repos = EMPTY_REPOS,
  defaultAdvancedOpen = false,
  agentPromptMaxLength = null,
  onOpenChange,
  onSave,
  onCloseAutoFocus
}: TerminalQuickCommandDialogProps): React.JSX.Element {
  const t = useTranslate()
  const fallbackAgent: TuiAgent =
    getAgentCatalog().find((entry) => supportsTerminalAgentQuickCommand(entry.id))?.id ?? 'claude'
  const [configuration, setConfiguration] = useState<RunConfiguration | null>(null)
  const [draft, setDraft] = useState<TerminalQuickCommand>(command)
  const wasOpenRef = useRef(open)
  const savingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  const syncedCommandRef = useRef(command)
  const draftMemoryRef = useRef<ReturnType<typeof createTerminalQuickCommandDialogDraftMemory>>(
    undefined!
  )
  draftMemoryRef.current ??= createTerminalQuickCommandDialogDraftMemory(command, fallbackAgent)
  const initialScope = getTerminalQuickCommandScope(command)
  const lastRepoScopeIdRef = useRef<string | null>(
    initialScope.type === 'repo' ? initialScope.repoId : null
  )
  const [advancedOpen, setAdvancedOpen] = useState(defaultAdvancedOpen)
  const selectedAction = getTerminalQuickCommandAction(draft)
  const selectedScope = getTerminalQuickCommandScope(draft)
  const isAgentAction = isTerminalAgentQuickCommand(draft)
  const selectedRepo =
    selectedScope.type === 'repo'
      ? (repos.find((repo) => repo.id === selectedScope.repoId) ?? null)
      : null
  const selectedRepoId = selectedRepo?.id ?? ''
  const selectedFolderId =
    selectedScope.type === 'repo' ? folderIdOfSelector(selectedScope.repoId) : undefined
  const selectedFolderName = useAppStoreKey('folderWorkspaces', (folders) =>
    selectedFolderId
      ? findFolderWorkspaceRecord(
          folders,
          selectedFolderId,
          hostId?.startsWith('runtime:') ? hostId : undefined
        )?.name
      : undefined
  )
  const selectedRepoMissing =
    selectedScope.type === 'repo' && selectedRepo === null && !selectedFolderName

  if (!open) {
    wasOpenRef.current = false
  } else if (!wasOpenRef.current || syncedCommandRef.current !== command) {
    wasOpenRef.current = true
    syncedCommandRef.current = command
    draftMemoryRef.current = createTerminalQuickCommandDialogDraftMemory(command, fallbackAgent)
    const commandScope = getTerminalQuickCommandScope(command)
    lastRepoScopeIdRef.current = commandScope.type === 'repo' ? commandScope.repoId : null
    setAdvancedOpen(defaultAdvancedOpen)
    setConfiguration(null)
    setDraft({ ...command })
  }

  const selectedAgent =
    isAgentAction && supportsTerminalAgentQuickCommand(draft.agent) ? draft.agent : fallbackAgent
  const configuring = !isAgentAction && configuration !== null
  const commands = configuring ? buildRunCommands(configuration) : null
  const existing = !isAgentAction && !configuring ? parseRunConfiguration(draft.command) : null
  const bodySize = getTerminalQuickCommandBodySize(
    selectedAction,
    isAgentAction ? draft.prompt : (commands?.run ?? draft.command),
    agentPromptMaxLength
  )
  // Why: past the limit the host refuses the save, so block it instead of losing the text.
  const bodyTooLong = bodySize.used > bodySize.max

  const setAction = (action: 'terminal-command' | 'agent-prompt'): void => {
    setDraft((current) => {
      const next = switchTerminalQuickCommandDialogAction(current, action, draftMemoryRef.current)
      draftMemoryRef.current = next.memory
      return next.draft
    })
  }

  const toggleAppendEnter = (): void => {
    setDraft((current) =>
      isTerminalAgentQuickCommand(current)
        ? current
        : (() => {
            const appendEnter = !current.appendEnter
            draftMemoryRef.current = {
              ...draftMemoryRef.current,
              terminalAppendEnter: appendEnter
            }
            return { ...current, appendEnter }
          })()
    )
  }

  const [attempted, setAttempted] = useSubmitAttempt(open)
  const saveDraft = async (): Promise<void> => {
    if (savingRef.current || (configuring && !commands)) {
      return
    }
    setAttempted(true)
    const next: TerminalQuickCommand = isTerminalAgentQuickCommand(draft)
      ? {
          id: draft.id,
          label: draft.label.trim(),
          action: 'agent-prompt',
          agent: draft.agent,
          prompt: draft.prompt.trimEnd(),
          scope: selectedScope
        }
      : {
          id: draft.id,
          label: draft.label.trim(),
          action: 'terminal-command',
          command: commands?.run ?? draft.command.trimEnd(),
          appendEnter: draft.appendEnter,
          scope: selectedScope
        }
    if (
      !next.label ||
      bodyTooLong ||
      (isTerminalAgentQuickCommand(next)
        ? !next.prompt.trim() || !supportsTerminalAgentQuickCommand(next.agent)
        : !next.command.trim())
    ) {
      return
    }
    savingRef.current = true
    setSaving(true)
    try {
      if (await onSave(next)) {
        onOpenChange(false)
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const changeOpen = (nextOpen: boolean): void => {
    if (!savingRef.current) {
      onOpenChange(nextOpen)
    }
  }

  const canSave =
    !saving &&
    (!configuring || commands !== null) &&
    (!isAgentAction || supportsTerminalAgentQuickCommand(draft.agent))

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {/* Why: fixed large width so Terminal ↔ Agent content swaps never reflow the shell. */}
      <DialogContent
        size="form"
        surface="panel"
        className="flex max-h-[min(90dvh,52rem)] w-[calc(100%-2rem)] max-w-4xl flex-col overflow-hidden sm:max-w-4xl"
        showCloseButton={false}
        busy={saving}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <div className="px-4 pt-4">
          <DialogHeader>
            <DialogTitle>
              {mode === 'edit'
                ? t(
                    'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.f9b184fc16',
                    'Edit Quick Command'
                  )
                : t(
                    'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.5b3f634a55',
                    'Add Quick Command'
                  )}
            </DialogTitle>
            <DialogDescription>
              {isAgentAction
                ? t(
                    'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.ed04233b3e',
                    'Saved items appear in the tab bar menu for one-click run.'
                  )
                : t(
                    'terminal.quick.newTabRun',
                    'The tab bar always runs this command in a new terminal.'
                  )}
            </DialogDescription>
          </DialogHeader>
        </div>

        {/* Why: Chromium won't wheel-scroll an overflowing fieldset, so a plain div owns the overflow. */}
        <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
          <fieldset
            disabled={saving}
            className="flex min-w-0 flex-col gap-4 p-4"
            onKeyDown={(event) => {
              if (
                event.defaultPrevented ||
                !(event.target instanceof Node) ||
                !event.currentTarget.contains(event.target)
              ) {
                return
              }
              if (
                isSelectAllShortcut(event) &&
                (event.target instanceof HTMLInputElement ||
                  event.target instanceof HTMLTextAreaElement)
              ) {
                event.preventDefault()
                event.stopPropagation()
                event.target.select()
                return
              }
              if (isScreenSubmitShortcut(event) && canSave && !event.repeat) {
                event.preventDefault()
                void saveDraft()
              }
            }}
          >
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
              <TerminalQuickCommandLabelField
                attempted={attempted}
                label={draft.label}
                setDraft={setDraft}
              />
              <div className="space-y-2">
                <Label>
                  {t(
                    'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.ec8f081919',
                    'Action'
                  )}
                </Label>
                <TerminalQuickCommandActionToggle
                  selectedAction={selectedAction}
                  onActionChange={setAction}
                />
              </div>
            </div>

            {!isAgentAction && (configuring || !draft.command.trim() || existing) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => {
                  if (configuring) {
                    if (commands) {
                      setDraft({ ...draft, command: commands.run })
                    }
                    setConfiguration(null)
                  } else {
                    setConfiguration(existing?.config ?? { runtime: 'node', program: '', args: '' })
                  }
                }}
              >
                {configuring
                  ? t(
                      'auto.components.terminal.quick.commands.TerminalQuickCommandActionToggle.b5ea4d64f6',
                      'Terminal Command'
                    )
                  : t('runConfiguration.title', 'Run configuration')}
              </Button>
            )}
            {configuring ? (
              <RunConfigurationFields config={configuration} onChange={setConfiguration} />
            ) : (
              <TerminalQuickCommandContentSection
                attempted={attempted}
                open={open}
                hostId={hostId}
                disabled={saving}
                draft={draft}
                isAgentAction={isAgentAction}
                selectedAgent={selectedAgent}
                bodySize={bodySize}
                draftMemoryRef={draftMemoryRef}
                setDraft={setDraft}
                toggleAppendEnter={toggleAppendEnter}
              />
            )}

            <TerminalQuickCommandAdvancedSection
              disabled={saving}
              repos={repos}
              advancedOpen={advancedOpen}
              selectedScope={selectedScope}
              selectedRepo={selectedRepo}
              selectedRepoId={selectedRepoId}
              selectedRepoMissing={selectedRepoMissing}
              selectedFolderName={selectedFolderName}
              lastRepoScopeIdRef={lastRepoScopeIdRef}
              setAdvancedOpen={setAdvancedOpen}
              setDraft={setDraft}
            />
          </fieldset>
        </div>

        <TerminalQuickCommandDialogFooter
          canSave={canSave}
          saving={saving}
          onCancel={() => changeOpen(false)}
          onSave={() => void saveDraft()}
        />
      </DialogContent>
    </Dialog>
  )
}
