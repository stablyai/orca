import { createElement, type ReactElement, type ReactNode } from 'react'
import { Smartphone, Terminal } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { BrowserFavicon } from '@/components/browser-pane/describe-page/browser-favicon'
import { useBrowserPagesHaveHeldPrompt } from '@/components/browser-pane/page-prompts/browser-page-prompt-held-state'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { getBrowserTabLabel } from '@/components/tab-bar/browser-tabs/browser-tab-label'
import { getEditorFileTabModeIcon } from '@/components/tab-bar/editor-tabs/editor-file-tab-mode-icon'
import { chatTabLabel } from '@/components/tab-bar/model/tab-bar-item-label'
import { useTranslate } from '@/i18n/use-translate'
import { formatSimulatorTabLabel } from '@/lib/simulator/tabs/simulator-tab-label'
import { useStructuredChatTabPresentation } from '@/runtime/native-chat/naming/structured-conversation-name'
import {
  useLiveTabLabel,
  useLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { getEditorDisplayLabel } from '@/store/slices/editor/presentation/editor-labels'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { structuredChatDisplayName } from '#shared/agent-session/view/structured-chat-row-name'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { disambiguatePlainShellTabTitles } from '#shared/workspace-layout/tab-groups/tab-title-resolution'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { resolveTerminalDisplayLabel } from '#shared/workspace-layout/tab-groups/terminal-display-label'

export type TabFaceParts = {
  /** Fills the box it is put in. */
  icon: ReactNode
  title: string
  /** The page is waiting for an answer. */
  mark?: ReactNode
}
type Props = { tab: Tab; children: (parts: TabFaceParts) => ReactElement }

/** An open tab's icon and name, as the tab bar gives them. */
export function TabFace(props: Props): ReactElement {
  switch (props.tab.contentType) {
    case 'terminal':
      return <TerminalFace {...props} />
    case 'browser':
      return <BrowserFace {...props} />
    case 'simulator':
      return <SimulatorFace {...props} />
    case 'agent-session':
      return <ChatFace {...props} />
    case 'check-details':
    case 'conflict-review':
    case 'diff':
    case 'editor':
    case 'git-graph':
    case 'pull-request':
    case 'room':
      return <EditorFace {...props} />
  }
}

const terminalTitles = new WeakMap<
  readonly TerminalTab[],
  {
    generated: boolean
    byId: Map<string, TerminalTab>
    next: number
    labels: ReturnType<typeof disambiguatePlainShellTabTitles>
  }
>()

function sharedTerminalTitles(tabs: readonly TerminalTab[], generated: boolean, id: string) {
  let titles = terminalTitles.get(tabs)
  if (!titles || titles.generated !== generated) {
    titles = {
      generated,
      byId: titles?.byId ?? new Map<string, TerminalTab>(),
      next: titles?.next ?? 0,
      labels: disambiguatePlainShellTabTitles(tabs, generated)
    }
    terminalTitles.set(tabs, titles)
  }
  // A single visible card may need only the first terminal.
  while (titles.next < tabs.length && !titles.byId.has(id)) {
    const tab = tabs[titles.next++]
    if (!titles.byId.has(tab.id)) {
      titles.byId.set(tab.id, tab)
    }
  }
  return titles
}

function TerminalFace({ tab, children }: Props): ReactElement {
  const t = useTranslate()
  const generatedTitlesEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.tabAutoGenerateTitle === true
  )
  const terminals = useAppStoreEntry('tabsByWorktree', tab.worktreeId)
  const titles = terminals && sharedTerminalTitles(terminals, generatedTitlesEnabled, tab.entityId)
  const terminal = titles?.byId.get(tab.entityId)
  const liveTitle = useLiveTerminalTabTitle(tab.entityId, terminal?.title ?? tab.label)
  const title = resolveTerminalDisplayLabel({
    tab,
    terminalTab: terminal,
    disambiguatedTitles: titles?.labels,
    generatedTitlesEnabled,
    liveTitle
  })
  return children({
    icon: <Terminal className="size-full" />,
    title: title || tab.label || t('threads.terminal', 'Terminal')
  })
}

function BrowserFace({ tab, children }: Props): ReactElement {
  const t = useTranslate()
  const browser = useAppStoreEntry('browserTabsByWorktree', tab.worktreeId, (browsers) =>
    browsers?.find(({ id }) => id === tab.entityId)
  )
  const waiting = useBrowserPagesHaveHeldPrompt(browser?.pageIds ?? [browser?.activePageId])
  const waitingLabel = t('browserTab.pendingPrompt', 'Page is waiting for a response')
  return children({
    icon: (
      <BrowserFavicon
        faviconUrl={browser?.faviconUrl}
        loading={browser?.loading}
        className="size-full"
      />
    ),
    title: browser ? getBrowserTabLabel(browser, t) : tab.label,
    mark: waiting ? (
      <span role="img" aria-label={waitingLabel} title={waitingLabel} className="shrink-0">
        <AgentQuestionIcon className="size-3.5" />
      </span>
    ) : null
  })
}

function SimulatorFace({ tab, children }: Props): ReactElement {
  const t = useTranslate()
  const label = useLiveTabLabel(tab.id, tab.label)
  return children({
    icon: <Smartphone className="size-full" />,
    title: formatSimulatorTabLabel(label, t)
  })
}

function ChatFace({ tab, children }: Props): ReactElement {
  const t = useTranslate()
  const { chatNaming, preWork } = useStructuredChatTabPresentation(tab, tab.label, false, undefined)
  return children({
    icon: (
      <AgentIcon
        agent={preWork?.agent === 'unknown' ? null : preWork?.agent}
        executionHostId={tab.executionHostId ?? undefined}
        className="size-full"
      />
    ),
    title: structuredChatDisplayName(
      tab.customLabel,
      chatNaming.name,
      chatTabLabel(preWork?.label ?? tab.label, t),
      chatNaming.userNamed ? 'user' : undefined
    )
  })
}

function EditorFace({ tab, children }: Props): ReactElement {
  const t = useTranslate()
  const file = useAppStoreKey('openFiles', (files) => firstOpenFileById(files, tab.entityId))
  const ModeIcon = file && getEditorFileTabModeIcon(file)
  return children({
    icon: ModeIcon ? (
      createElement(ModeIcon, { className: 'size-full' })
    ) : (
      <FileTypeIcon filePath={file?.filePath ?? tab.label} className="size-full" />
    ),
    title: file ? getEditorDisplayLabel(file, undefined, t) : tab.label
  })
}
