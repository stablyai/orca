import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { NativeChatApprovalCard } from './NativeChatApprovalCard'
import { NativeChatMessageList } from '../NativeChatMessageList'
import type { NativeChatLiveSession } from '../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'

export const fileChanges = defineFixture({
  width: 720,
  render: () => (
    <NativeChatApprovalCard
      approval={{
        title: 'Apply file changes?',
        description: 'Write access: /workspace',
        decisionReason: 'These changes write outside the sandbox.',
        detail:
          'update /workspace/src/greeting.ts\nadd /workspace/greeting.test.ts\n\n/workspace/src/greeting.ts\n@@ -1 +1 @@\n-export const greeting = "Hi"\n+export const greeting = "Hello"\n\n/workspace/greeting.test.ts\nexpect(greeting).toBe("Hello")\n',
        options: [
          { label: 'Allow', send: 'accept' },
          { label: 'Allow for this session', send: 'acceptForSession' },
          { label: 'Deny', send: 'decline' },
          { label: 'Stop', send: 'cancel' }
        ]
      }}
      onChoose={() => {}}
    />
  )
})

const expandDetails = (frame: HTMLElement): void => {
  frame
    .querySelector<HTMLButtonElement>('[data-native-chat-approval-card] [aria-expanded]')
    ?.click()
}

export const fileChangesExpanded = defineFixture({ ...fileChanges, interact: expandDetails })

export const narrowFileChanges = defineFixture({
  width: 360,
  render: () => (
    <NativeChatApprovalCard
      approval={{
        title: 'Apply file changes?',
        description: 'Write access: /workspace/long-project-name/src',
        decisionReason: 'These changes write outside the sandbox.',
        detail: `update /workspace/long-project-name/src/greeting.ts\nadd /workspace/long-project-name/greeting.test.ts\n\n${'argument-context '.repeat(40)}\n@@ -1 +1 @@\n-old\n+new\n${'+long proposal line\n'.repeat(30)}`,
        options: [
          { label: 'Allow', send: 'accept' },
          { label: 'Allow for this session', send: 'acceptForSession' },
          { label: 'Deny', send: 'decline' },
          { label: 'Stop', send: 'cancel' }
        ]
      }}
      onChoose={() => {}}
    />
  )
})

export const narrowFileChangesExpanded = defineFixture({
  ...narrowFileChanges,
  interact: expandDetails
})

const CHAT_START = Date.parse('2026-11-11T20:09:00.000Z')
const reply = (id: string, role: NativeChatMessage['role'], minute: number, text: string) =>
  ({
    id,
    role,
    source: 'transcript',
    timestamp: CHAT_START + minute * 60_000,
    blocks: [{ type: 'text', text }]
  }) satisfies NativeChatMessage
const transcript: NativeChatLiveSession = {
  messages: [
    reply('ask', 'user', 0, 'Rebuild the dialog titles from the spec file.'),
    reply('answer', 'assistant', 1, 'Reading the spec, then I will run the script.')
  ],
  agent: 'claude',
  sessionId: 'fixture',
  status: 'ready',
  readPhase: 'ready',
  hasMore: false,
  loadingEarlier: false,
  olderHistoryGeneration: 0,
  loadEarlier: async () => 'applied'
}
const longCommand = `cd ~/orca/workspaces/orca/github-install-dialog-long-branch-name && python3 scripts/dialog_title.py --spec dialog.json --out build/titles.json --verbose`

// The chat as the pane lays it out: rows, a quiet tool prompt, a full terminal prompt, the composer.
function inChat(): React.JSX.Element {
  return (
    <div className="native-chat-appearance flex flex-col bg-chat-pane pb-3">
      <NativeChatMessageList session={transcript} isWorking={false} expandSignal={false} />
      <NativeChatApprovalCard
        placement="stacked"
        approval={{
          title: 'Allow Bash?',
          detail: longCommand,
          options: [
            { label: 'Allow', send: 'allow' },
            { label: 'Deny', send: 'deny' }
          ]
        }}
        onChoose={() => {}}
        onCancel={() => {}}
      />
      <NativeChatApprovalCard
        parsedFromTerminal
        approval={{
          title:
            'Do you trust the files in ~/orca/workspaces/orca/github-install-dialog-long-branch-name?',
          description: 'Claude Code may read, write and run files in this folder.',
          options: [
            { label: 'Yes, proceed', send: '1' },
            { label: 'No, exit', send: '2' }
          ]
        }}
        onChoose={() => {}}
      />
      <div className="px-3 pt-2 sm:px-4">
        <div className="mx-auto h-20 w-full max-w-(--chat-content-max-width) rounded-xl border border-border bg-card px-3 py-2 text-sm text-muted-foreground">
          Ask anything, @ to mention files, / for commands
        </div>
      </div>
    </div>
  )
}

export const inChatWide = defineFixture({ width: 720, render: inChat })

export const inChatNarrow = defineFixture({ width: 360, render: inChat })

const bashApproval = {
  title: 'Allow Bash?',
  toolName: 'Bash',
  description: 'Remove notes.txt',
  detail: '{"command":"rm notes.txt"}',
  options: [
    { label: 'Allow', send: 'allow' },
    { label: 'Allow for this session', send: 'allowForSession' },
    { label: 'Deny', send: 'deny', declines: true as const }
  ]
}

const planApproval = {
  title: 'Review proposed plan',
  subject: {
    kind: 'plan' as const,
    text: '## Plan\n\n1. Add a `greeting.txt` with "hello".\n2. Print it with `cat`.'
  },
  options: [
    { label: 'Approve plan', send: 'allow' },
    { label: 'Keep planning', send: 'deny', declines: true as const }
  ]
}

const replyWords = (value: string, plan = false) => ({
  optionId: 'deny',
  value,
  disabled: false,
  onChange: () => {},
  onSend: () => {},
  sendLabel: plan ? 'Send and keep planning' : 'Deny and send',
  placeholder: plan ? 'Or tell Claude what to change…' : 'Or tell Claude what to do instead…'
})

const flaggedScriptApproval = {
  ...bashApproval,
  description: 'Check timeouts first, then recheck types and messages',
  decisionReason:
    'Dangerous rm operation on possibly-empty variable path: "$S" in `rm -rf "$S"` (use a literal path: $S is set in this command from $(dirname "$(ls -td ${TMPDIR:-/tmp}/tmp.*/check.ts | head -1)"), which prints the current directory (as `.`) when its input is empty)',
  detail: JSON.stringify({
    command: `P=src/main/fetch.ts\npython3 -c "\np='$P'; s=open(p).read()\nprint(len(s))\n"\nS=$(dirname "$(ls -td /tmp/tmp.*/check.ts | head -1)")\nrm -rf "$S"`,
    timeout: 90000
  })
}

/** A multi-line script the agent's own check flagged, with a reason and other arguments. */
export const flaggedScript = defineFixture({
  width: 760,
  render: () => (
    <NativeChatApprovalCard
      approval={flaggedScriptApproval}
      onChoose={() => {}}
      onCancel={() => {}}
      declineWords={replyWords('')}
    />
  )
})

export const flaggedScriptExpanded = defineFixture({
  ...flaggedScript,
  interact: (frame) =>
    frame
      .querySelector<HTMLButtonElement>('[data-native-chat-approval-card] [aria-expanded]')
      ?.click()
})

export const flaggedScriptInChat = defineFixture({
  width: 760,
  render: () => (
    <div className="native-chat-appearance flex flex-col bg-chat-pane pb-3">
      <NativeChatMessageList session={transcript} isWorking={false} expandSignal={false} />
      {flaggedScript.render()}
    </div>
  )
})

export const flaggedScriptNarrow = defineFixture({ ...flaggedScript, width: 360 })

/** The reply field above a tool approval's choices, empty and with words typed. */
export const replyField = defineFixture({
  width: 720,
  render: () => (
    <NativeChatApprovalCard
      approval={bashApproval}
      onChoose={() => {}}
      onCancel={() => {}}
      declineWords={replyWords('')}
    />
  )
})

export const replyTyped = defineFixture({
  width: 720,
  render: () => (
    <NativeChatApprovalCard
      approval={bashApproval}
      onChoose={() => {}}
      onCancel={() => {}}
      declineWords={replyWords('keep the file, just print its size')}
    />
  )
})

export const replyNarrow = defineFixture({ ...replyField, width: 360 })

export const replyNarrowTyped = defineFixture({ ...replyTyped, width: 360 })

export const planReply = defineFixture({
  width: 720,
  render: () => (
    <NativeChatApprovalCard
      approval={planApproval}
      onChoose={() => {}}
      onCancel={() => {}}
      declineWords={replyWords('', true)}
    />
  )
})

export const planReplyTyped = defineFixture({
  width: 720,
  render: () => (
    <NativeChatApprovalCard
      approval={planApproval}
      onChoose={() => {}}
      onCancel={() => {}}
      declineWords={replyWords('make the new line say "goodbye"', true)}
    />
  )
})

const antigravityApproval = {
  title: 'Read project files',
  detail: 'python3 --version',
  options: [
    { label: 'Allow', send: 'allow' },
    { label: 'Deny', send: 'deny', declines: true as const }
  ]
}

export const antigravityAutoBefore = defineFixture({
  width: 420,
  store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' } },
  render: () => <NativeChatApprovalCard approval={antigravityApproval} onChoose={() => {}} />
})

export const antigravityAutoEscalated = defineFixture({
  width: 420,
  store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' } },
  render: () => (
    <NativeChatApprovalCard
      approval={{
        ...antigravityApproval,
        automaticReview: {
          provider: 'antigravity',
          result: {
            decision: 'escalated',
            mode: 'auto',
            trigger: { type: 'review_required', detail: 'This command needs manual review.' }
          }
        }
      }}
      onChoose={() => {}}
    />
  )
})

export const antigravityAutoUnavailable = defineFixture({
  width: 420,
  store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' } },
  render: () => (
    <NativeChatApprovalCard
      approval={{
        ...antigravityApproval,
        decisionReason:
          'Antigravity automatic review result and escalation reason are unavailable.',
        automaticReview: { provider: 'antigravity', result: null }
      }}
      onChoose={() => {}}
    />
  )
})
