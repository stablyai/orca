import { useQuickCommandEditor, type QuickCommandSession } from './quick-command-recovery'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BottomDrawer, PushLevels } from '../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ConfirmContent, useDiscardQuestion } from '../../components/sheets/ConfirmModal'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { terminalQuickCommandMatchesWorkspaceProject } from '#shared/terminal/quick-commands/terminal-quick-command-project-scope'
import { searchTerminalQuickCommands } from '#shared/terminal/quick-commands/terminal-quick-command-search'
import { useQuickCommands } from './use-quick-commands'
import { QuickCommandEditorForm } from './QuickCommandEditorForm'
import { QuickCommandAgentPicker, QuickCommandsList } from './QuickCommandsList'
import {
  createEmptyQuickCommandDraft,
  draftToQuickCommand,
  isQuickCommandDraftValid,
  quickCommandToDraft
} from './quick-command-draft'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

// The menu closes, then opens the sheet: its read stays wanted across that gap.
const MENU_HANDOFF_MS = 1000
const VIEW_DEPTH = { list: 0, editor: 1, agent: 2, delete: 2, discard: 2 } as const

function useMenuHandoff(menuOpen: boolean): boolean {
  const [held, setHeld] = useState(menuOpen)
  if (menuOpen && !held) {
    setHeld(true)
  }
  useEffect(() => {
    if (menuOpen) {
      return undefined
    }
    const timer = setTimeout(() => setHeld(false), MENU_HANDOFF_MS)
    return () => clearTimeout(timer)
  }, [menuOpen])
  return held
}

type Props = QuickCommandSession & {
  available: boolean
  /** The menu with this sheet's row is open: read the list now, so the sheet opens with it. */
  menuOpen: boolean
  repoId: string | null
  repoName: string | null
  executionHostId: string | null
  agentPromptMaxLength: number | null
  onLaunch: (command: TerminalQuickCommand) => boolean
}

export function QuickCommandsSheet(props: Props) {
  const {
    visible,
    available,
    menuOpen,
    setVisible,
    client,
    repoId,
    repoName,
    executionHostId,
    agentPromptMaxLength,
    onLaunch
  } = props
  const t = useMobileTranslation()
  const handedOver = useMenuHandoff(menuOpen)
  const { commands, projectSetups, loading, ready, error, persist, retry } = useQuickCommands({
    client,
    enabled: (visible || handedOver) && available,
    readProjectSetups: repoId !== null
  })
  const targetHostId = normalizeExecutionHostId(executionHostId) ?? LOCAL_EXECUTION_HOST_ID
  const { view, setView, draft, setDraft, sentCommandIdRef, restoring } =
    useQuickCommandEditor(props)
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState(false)
  const saveOwnerRef = useRef<symbol | null>(null)
  const draftRevisionRef = useRef(0)
  const editorGenerationRef = useRef(0)

  const editing = draft !== null
  const previousSurface = useRef({ visible, client, repoId })
  useLayoutEffect(() => {
    if (visible && !available && !editing) {
      setVisible(false)
    }
    const contextChanged =
      previousSurface.current.client !== client || previousSurface.current.repoId !== repoId
    if (visible !== previousSurface.current.visible || contextChanged) {
      draftRevisionRef.current += 1
      editorGenerationRef.current += 1
      previousSurface.current = { visible, client, repoId }
      if (contextChanged) {
        saveOwnerRef.current = null
        setSaving(false)
      }
      if (contextChanged || (visible && !restoring.current)) {
        setView('list')
        setQuery('')
        setDraft(null)
      }
      restoring.current = false
    }
  }, [visible, available, editing, client, repoId, setVisible, restoring])

  const scoped = useMemo(() => {
    const matching = commands.filter((command) =>
      terminalQuickCommandMatchesWorkspaceProject(command, {
        commandHostId: LOCAL_EXECUTION_HOST_ID,
        projectHostSetups: projectSetups,
        targetHostId,
        targetRepoId: repoId
      })
    )
    return {
      count: matching.length,
      repo: matching.filter((command) => command.scope?.type === 'repo'),
      global: matching.filter((command) => command.scope?.type !== 'repo')
    }
  }, [commands, projectSetups, targetHostId, repoId])
  // Desktop's ranked search, run per section like its tab-bar menu.
  const repoCommands = useMemo(
    () => searchTerminalQuickCommands(scoped.repo, query),
    [scoped, query]
  )
  const globalCommands = useMemo(
    () => searchTerminalQuickCommands(scoped.global, query),
    [scoped, query]
  )

  const openEditor = (command?: TerminalQuickCommand) => {
    draftRevisionRef.current += 1
    editorGenerationRef.current += 1
    sentCommandIdRef.current = null
    const initial = command
      ? quickCommandToDraft(command)
      : createEmptyQuickCommandDraft(repoId ? { type: 'repo', repoId } : { type: 'global' })
    setDraft({ ...initial, initial })
    setView('editor')
  }

  const handleLaunch = (command: TerminalQuickCommand) => {
    if (onLaunch(command)) {
      setVisible(false)
    }
  }

  const handleSave = async () => {
    if (!draft || !ready || saveOwnerRef.current !== null) {
      return
    }
    const built = draftToQuickCommand(
      { ...draft, id: draft.id ?? sentCommandIdRef.current },
      agentPromptMaxLength
    )
    if (!built) {
      return
    }
    // Why: a failed save may still have reached the host, so a retry must upsert the same id.
    sentCommandIdRef.current = built.id
    // Why: state cannot lock out a second tap until React commits the disabled UI.
    const saveOwner = Symbol()
    saveOwnerRef.current = saveOwner
    setSaving(true)
    const savedRevision = draftRevisionRef.current
    const savedEditor = editorGenerationRef.current
    try {
      const ok = await persist({ type: 'upsert', command: built })
      if (ok && draftRevisionRef.current === savedRevision) {
        setView('list')
        setDraft(null)
      } else if (ok && editorGenerationRef.current === savedEditor) {
        const initial = quickCommandToDraft(built)
        setDraft((current) => (current ? { ...current, id: built.id, initial } : current))
      }
    } finally {
      if (saveOwnerRef.current === saveOwner) {
        saveOwnerRef.current = null
        setSaving(false)
      }
    }
  }

  const title =
    view === 'editor'
      ? draft?.id
        ? t('session.quickCommandsSheet.editTitle', 'Edit Quick Command')
        : t('session.quickCommandsSheet.addTitle', 'Add Quick Command')
      : view === 'agent'
        ? t('session.quickCommandsSheet.chooseAgentTitle', 'Choose Agent')
        : t('session.quickCommandsSheet.title', 'Quick Commands')

  const backToList = () => {
    draftRevisionRef.current += 1
    setView('list')
    setDraft(null)
  }

  const hasUnsavedText =
    draft &&
    (['label', 'command', 'prompt'] as const).some(
      (field) => draft[field].trimEnd() !== draft.initial[field].trimEnd()
    )
  const close = () => setVisible(false)
  const guard = useDiscardQuestion({
    unsaved: Boolean(hasUnsavedText),
    subject: title,
    onClose: close
  })
  const dismissProps =
    view === 'delete'
      ? { dismissible: false, onDismissBlocked: () => setView('editor') }
      : guard.dismissProps
  // A level of its own, so the list under the editor keeps its place through the question too.
  const level = guard.question ? 'discard' : view

  return (
    <BottomDrawer visible={visible} {...dismissProps} onClose={close}>
      <PushLevels level={level} depth={VIEW_DEPTH[level]}>
        {guard.question}
        {/* Validation scans the whole prompt, so a hidden sheet skips it. */}
        {visible && level === 'editor' && draft ? (
          <SheetHeader
            title={title}
            leading={{
              label: t('common.cancel', 'Cancel'),
              symbol: 'close',
              onPress: () => guard.leave(backToList),
              takesBack: true
            }}
            trailing={
              retry
                ? { label: t('common.retry', 'Retry'), symbol: 'reset', onPress: retry }
                : {
                    label: draft.id
                      ? t('common.save', 'Save')
                      : t('session.quickCommandsSheet.add', 'Add'),
                    symbol: 'check',
                    onPress: () => void handleSave(),
                    disabled: !ready || !isQuickCommandDraftValid(draft, agentPromptMaxLength),
                    busy: saving
                  }
            }
          />
        ) : level === 'agent' ? (
          <SheetHeader
            title={title}
            onBack={{
              label: t('common.back', 'Back'),
              onPress: () => {
                draftRevisionRef.current += 1
                setView('editor')
              }
            }}
          />
        ) : level === 'delete' || level === 'discard' ? null : (
          <SheetHeader title={title} />
        )}

        {level === 'list' ? (
          <QuickCommandsList
            repoCommands={repoCommands}
            globalCommands={globalCommands}
            totalCount={scoped.count}
            query={query}
            loading={loading}
            disabled={!ready}
            error={error}
            onRetry={retry}
            onQueryChange={setQuery}
            onLaunch={handleLaunch}
            onEdit={openEditor}
            onAdd={() => openEditor()}
          />
        ) : null}

        {level === 'delete' && draft?.id ? (
          <ConfirmContent
            title={t('common.delete', 'Delete')}
            message={[
              draft.initial.label || t('session.quickCommandsSheet.untitled', 'Untitled'),
              t(
                'session.quickCommandsSheet.deleteConfirmMessage',
                'This quick command will be removed from your saved list.'
              )
            ]}
            confirmLabel={t('common.delete', 'Delete')}
            destructive
            onConfirm={() => {
              if (draft.id) {
                void persist({ type: 'delete', id: draft.id })
                backToList()
              }
            }}
            // A lost connection holds the confirm back: the delete would be dropped unsaid.
            confirmInSheet={{ ready, busy: false }}
            onCancel={() => setView('editor')}
          />
        ) : null}

        {level === 'editor' && draft ? (
          <QuickCommandEditorForm
            draft={draft}
            error={error}
            repoId={repoId}
            repoName={repoName}
            agentPromptMaxLength={agentPromptMaxLength}
            onChange={(patch) => {
              draftRevisionRef.current += 1
              setDraft((current) => (current ? { ...current, ...patch } : current))
            }}
            onOpenAgentPicker={() => {
              draftRevisionRef.current += 1
              setView('agent')
            }}
            onDelete={draft.id ? () => setView('delete') : undefined}
            deleteDisabled={!ready || saving}
          />
        ) : null}

        {level === 'agent' && draft ? (
          <QuickCommandAgentPicker
            selected={draft.agent}
            onSelect={(agent) => {
              draftRevisionRef.current += 1
              setDraft((current) => (current ? { ...current, agent } : current))
              setView('editor')
            }}
          />
        ) : null}
      </PushLevels>
    </BottomDrawer>
  )
}
