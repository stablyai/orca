import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Toaster } from '@/components/ui/sonner'
import {
  NativeChatComposerTrayProvider,
  NativeChatComposerTrayStack,
  useNativeChatComposerTasksSlot
} from '../../../composer/tray/NativeChatComposerTrayStack'
import { NativeChatDock, NativeChatDockTranscript } from '../../../pane/dock/NativeChatDock'
import { NativeChatQuestionCard } from '../../../prompts/NativeChatQuestionCard'
import { useNativeChatDockJoinedCard } from '../../../pane/dock/native-chat-dock-joined-card'
import { NativeChatQueuedMessageList } from '../../../queue/NativeChatQueuedMessageList'
import type { StructuredAgentSessionQueuedMessagesController } from '../../../queue/use-structured-agent-session-queued-messages'
import {
  NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS,
  nativeChatAppearanceStyle,
  nativeChatTranscriptOuterClass
} from '../../../appearance/native-chat-appearance-style'
import { NativeChatJumpToLatest } from '../../../viewport/scroll/NativeChatJumpToLatest'
import { NativeChatWorkerDockFrame } from './NativeChatWorkerDockFrame'
import {
  NativeChatWorkerChipHost,
  NativeChatWorkerChipSlot,
  WorkerChipPortal
} from './worker-chip-slot'
import { NativeChatTaskList } from '../NativeChatTaskList'

// Dev-only: the chat pane the worker dock fixtures render their strip in.
/** The strip in a full-height chat pane above a message box, as a chat shows it. */
const queued = [
  'Check the release notes.',
  'Then open the PR against main and ask for a review from the dock owners.'
]
const queue = (count: number): StructuredAgentSessionQueuedMessagesController => ({
  cards: queued.slice(0, count).map((text, position) => ({
    messageId: `fixture-queued-${position}`,
    position,
    state: 'waiting' as const,
    hold: 'turn' as const,
    text
  })),
  queueCapable: true,
  holds: () => false,
  agentMail: [],
  agentMailEditable: () => false,
  mailLeads: false,
  stopping: false,
  clearCapable: true,
  pause: null,
  resume: async () => true,
  clear: async () => true,
  queuePending: null,
  pending: () => null,
  steer: async () => {},
  remove: async () => {},
  editCapable: false,
  editor: undefined,
  edit: async () => {},
  steerHead: undefined,
  isWorking: true
})

function FixtureQueue({ queuedCount }: { queuedCount: number | 'recover-last' }) {
  const [deleted, setDeleted] = useState(false)
  if (queuedCount !== 'recover-last') {
    return <NativeChatQueuedMessageList controller={queue(queuedCount)} chatWorktreeId={null} />
  }
  return (
    <NativeChatQueuedMessageList
      chatWorktreeId={null}
      controller={{
        ...queue(deleted ? 0 : 1),
        remove: async (_, onDeleted) => {
          setDeleted(true)
          onDeleted?.(queued[0])
        }
      }}
      recovery={{
        composerRef: { current: null },
        composerReady: true,
        draftScopeKey: 'fixture:dock-alignment',
        host: 'local',
        conversation: 'fixture',
        floor: 0,
        clearing: false,
        current: true
      }}
    />
  )
}

const FIXTURE_TASKS = {
  tasks: [
    { content: 'Move the worker chip above the task list', status: 'completed' as const },
    { content: 'Let the transcript run under the chip', status: 'in_progress' as const },
    { content: 'Check every width and theme', status: 'pending' as const }
  ]
}

type FixtureOverlay =
  | React.ReactNode
  | ((rootRef: RefObject<HTMLDivElement | null>) => React.ReactNode)

// The chat's own transcript end padding and Jump to latest, so the pill's clearance is real.
function FixtureTranscript({ overlay, end }: { overlay?: FixtureOverlay; end?: React.ReactNode }) {
  const [away, setAway] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  // Starts at the end once the pill has reserved its room, and stays there while the reader
  // follows it and a row opens, as the chat's own list does.
  useEffect(() => {
    const element = scroller.current
    if (!element) {
      return
    }
    const toEnd = () => {
      if (following.current) {
        element.scrollTop = element.scrollHeight
      }
    }
    const frame = requestAnimationFrame(toEnd)
    const observer = new ResizeObserver(toEnd)
    for (const child of element.children) {
      observer.observe(child, { box: 'border-box' })
    }
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [])
  return (
    <div
      ref={rootRef}
      className="relative flex min-h-[var(--native-chat-worker-chip-room,0px)] flex-1 flex-col"
    >
      <div
        ref={scroller}
        data-fixture-transcript=""
        data-native-chat-scroll=""
        className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          const element = event.currentTarget
          const atEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - 4
          following.current = atEnd
          setAway(!atEnd)
        }}
      >
        <div className={nativeChatTranscriptOuterClass()}>
          <div
            data-native-chat-transcript-column=""
            className={`${NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS} text-sm text-chat-foreground`}
          >
            {Array.from({ length: 30 }, (_, index) => (
              <p key={index}>
                Transcript line {index + 1}: the coordinator reports on its workers.
              </p>
            ))}
            <p data-fixture-last-line="">Last line: every worker has reported in.</p>
            {end}
          </div>
        </div>
      </div>
      {typeof overlay === 'function' ? overlay(rootRef) : overlay}
      <NativeChatJumpToLatest
        visible={away}
        onJump={() => {
          const element = scroller.current
          if (element) {
            following.current = true
            element.scrollTop = element.scrollHeight
          }
        }}
      />
    </div>
  )
}

/** The chat's own question, taking the dock's joined card as the chat's prompt slot does. */
function FixtureQuestionCard() {
  return (
    <NativeChatQuestionCard
      prompt={{
        questions: [
          {
            header: 'Release notes',
            question: 'Which change should the release notes lead with?',
            multiSelect: false,
            options: [
              {
                label: 'Worker reliability',
                description: 'Show the active work and recent failures.'
              },
              {
                label: 'Composer layout',
                description: 'Highlight changes to the message box.'
              }
            ]
          }
        ]
      }}
      onAnswer={() => {}}
      onCancel={() => {}}
      joinedAbove={useNativeChatDockJoinedCard('prompt')}
    />
  )
}

function FixtureTasks() {
  const traySlot = useNativeChatComposerTasksSlot()
  if (traySlot.hosted) {
    return traySlot.slot
      ? createPortal(
          <NativeChatTaskList list={FIXTURE_TASKS} presentation="composer" />,
          traySlot.slot
        )
      : null
  }
  return (
    <div className="shrink-0 px-3 pb-2 sm:px-4">
      <div className="mx-auto w-full max-w-(--chat-content-max-width) overflow-hidden rounded-lg border border-border bg-muted/30">
        <NativeChatTaskList list={FIXTURE_TASKS} presentation="composer" />
      </div>
    </div>
  )
}

/** As a chat draws it: the chip's owner stays mounted while the message list it draws in is
 *  replaced (history turning ready, a /clear); the hidden button replaces it. */
function HostedMessageList(props: {
  strip: React.ReactNode
  find?: FixtureOverlay
  end?: React.ReactNode
  tasks?: boolean
  dockTranscript?: boolean
}) {
  const [epoch, setEpoch] = useState(0)
  const hosted = (
    <NativeChatWorkerChipHost
      chip={
        <WorkerChipPortal>
          <NativeChatWorkerDockFrame overlay>{props.strip}</NativeChatWorkerDockFrame>
        </WorkerChipPortal>
      }
    >
      <button
        type="button"
        hidden
        data-fixture-remount-list=""
        onClick={() => setEpoch((value) => value + 1)}
      />
      <div
        key={epoch}
        data-fixture-list-epoch={epoch}
        className={
          props.dockTranscript
            ? 'relative flex min-h-0 flex-1 flex-col'
            : 'relative flex min-h-[var(--native-chat-worker-chip-floor,0px)] flex-1 flex-col'
        }
      >
        <FixtureTranscript overlay={props.find} end={props.end} />
        <NativeChatWorkerChipSlot />
        {props.tasks ? <FixtureTasks /> : null}
      </div>
    </NativeChatWorkerChipHost>
  )
  return props.dockTranscript ? (
    <NativeChatDockTranscript>{hosted}</NativeChatDockTranscript>
  ) : (
    hosted
  )
}

export function workerDockFixturePane(
  strip: React.ReactNode,
  sections?: 'question' | 'queue' | 'both',
  /** The rest of the chat's stack: a goal, more queued messages, the find bar, and a prompt card
   *  that stands in for the message box as a chat's does. */
  more: {
    goal?: React.ReactNode
    mcp?: React.ReactNode
    find?: FixtureOverlay
    queued?: number | 'recover-last'
    promptReplacesComposer?: boolean
    /** The real message box in place of the stand-in. */
    composer?: React.ReactNode
    /** A docked task list under the chip's row, as a chat with a plan shows it. */
    tasks?: boolean
    /** The chip drawn through its slot, with a list that can be replaced under it. */
    hosted?: boolean
    /** Wrap the hosted transcript in the real NativeChatDockTranscript fit contract. */
    dockTranscript?: boolean
    /** Rows after the transcript's last line, as a notice ending the chat. */
    transcriptEnd?: React.ReactNode
    /** Another prompt in the question card's place (an approval, a folded question). */
    promptCard?: React.ReactNode
  } = {}
) {
  const prompt = sections === 'question' || sections === 'both'
  return (
    <div
      data-native-chat-root=""
      className="native-chat-appearance flex h-[calc(100vh-2rem)] flex-col bg-chat-canvas [container-type:size]"
      style={nativeChatAppearanceStyle({})}
    >
      <NativeChatComposerTrayProvider>
        {more.hosted ? (
          <HostedMessageList
            strip={strip}
            find={more.find}
            end={more.transcriptEnd}
            tasks={more.tasks}
            dockTranscript={more.dockTranscript}
          />
        ) : (
          // As a chat's message list: the transcript, the chip's row at its end, then the task list.
          <div className="relative flex min-h-[var(--native-chat-worker-chip-floor,0px)] flex-1 flex-col">
            <FixtureTranscript overlay={more.find} end={more.transcriptEnd} />
            <NativeChatWorkerDockFrame overlay>{strip}</NativeChatWorkerDockFrame>
            {more.tasks ? <FixtureTasks /> : null}
          </div>
        )}
        <Toaster />
        <NativeChatDock>
          {prompt ? (more.promptCard ?? <FixtureQuestionCard />) : null}
          <NativeChatComposerTrayStack>
            {prompt ? null : more.goal}
            {prompt ? null : more.mcp}
            {sections === 'queue' || sections === 'both' ? (
              <FixtureQueue queuedCount={more.queued ?? 1} />
            ) : null}
          </NativeChatComposerTrayStack>
          {prompt && more.promptReplacesComposer ? null : more.composer ? (
            more.composer
          ) : (
            <div
              data-native-chat-composer-scope="fixture"
              className="shrink-0 px-3 pt-2 pb-4 sm:px-4"
            >
              <div className="mx-auto max-w-(--chat-content-max-width) rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs">
                <textarea
                  data-fixture-composer=""
                  data-native-chat-prompt-editor="true"
                  aria-label="Message"
                  className="block min-h-12 w-full resize-none bg-transparent px-2 py-2 text-sm text-chat-foreground outline-none"
                  defaultValue=""
                  placeholder="Ask anything, / for commands, @ for context"
                />
              </div>
            </div>
          )}
        </NativeChatDock>
      </NativeChatComposerTrayProvider>
    </div>
  )
}
