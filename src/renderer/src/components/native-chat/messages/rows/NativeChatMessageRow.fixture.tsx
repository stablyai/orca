import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AgentJournalSubmission } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { MessageRow } from './NativeChatMessageRow'
import { useStructuredAgentSessionDeliveryNotices } from '../../session/structured/delivery/use-structured-agent-session-delivery-notices'
import { NativeChatHostSetupContext } from '../../host-access/native-chat-host-setup'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../../appearance/native-chat-appearance-style'

const signInView = { signIn: { signingIn: false, signIn: () => {} }, install: null }

function RecordedSteer({
  state,
  unread
}: {
  state: AgentJournalSubmission['dispatchState']
  unread?: true
}) {
  const notices = useStructuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [
      {
        clientMessageId: 'steer',
        fence: 1,
        payloadFingerprint: 'steer',
        dispatchState: state,
        providerItemId: null,
        reason: state === 'rejected' ? 'Codex refused the message.' : null,
        submittedAt: 1,
        resolvedAt: state === 'pending' ? null : 2,
        handoverRecorded: true
      }
    ],
    journalItems: [],
    agentName: 'Codex',
    startFailures: []
  })
  const id = agentJournalSubmissionKey('steer')
  return (
    <MessageRow
      message={{
        id,
        role: 'user',
        timestamp: 0,
        source: 'transcript',
        blocks: [{ type: 'text', text: 'Ignore failures outside this branch.' }],
        ...(unread ? { unreadSteer: true as const } : {})
      }}
      expandSignal={false}
      onScrollMessageToTop={() => {}}
      deliveryNotice={notices.get(id)}
    />
  )
}

export const pending = defineFixture({
  width: 480,
  render: () => <RecordedSteer state="pending" />
})
export const unread = defineFixture({
  width: 480,
  render: () => <RecordedSteer state="pending" unread />
})
export const accepted = defineFixture({
  width: 480,
  render: () => <RecordedSteer state="accepted" />
})
export const rejected = defineFixture({
  width: 480,
  render: () => <RecordedSteer state="rejected" />
})

export const signedOut = defineFixture({
  width: 640,
  render: () => (
    <NativeChatHostSetupContext.Provider value={signInView}>
      <div className="native-chat-appearance p-4">
        <MessageRow
          agentName="OpenCode"
          message={{
            id: 'signed-out',
            role: 'system',
            timestamp: 0,
            source: 'transcript',
            blocks: [
              {
                type: 'text',
                tone: 'error',
                text: 'Sign in to OpenCode.',
                failure: { kind: 'notSignedIn' }
              }
            ]
          }}
          expandSignal={false}
          onScrollMessageToTop={() => {}}
        />
      </div>
    </NativeChatHostSetupContext.Provider>
  )
})

export const signedOutDelivery = defineFixture({
  width: 640,
  render: () => (
    <NativeChatHostSetupContext.Provider value={signInView}>
      <div className="native-chat-appearance p-4">
        <MessageRow
          agentName="Pi"
          message={{
            id: 'signed-out-delivery',
            role: 'user',
            timestamp: 0,
            source: 'transcript',
            blocks: [{ type: 'text', text: 'Check the deploy logs.' }]
          }}
          deliveryNotice={{
            text: 'Sign in to Pi by running pi and using /login, then send again.',
            failureKind: 'notSignedIn'
          }}
          expandSignal={false}
          onScrollMessageToTop={() => {}}
        />
      </div>
    </NativeChatHostSetupContext.Provider>
  )
})

export const dollars = defineFixture({
  width: 640,
  render: () => (
    <div className="native-chat-appearance space-y-4 p-4">
      <MessageRow
        message={{
          id: 'dollar-question',
          role: 'user',
          timestamp: 0,
          source: 'transcript',
          blocks: [{ type: 'text', text: 'Can I use `$HOME/bin:$PATH`? It costs $5 or $10.' }]
        }}
        expandSignal={false}
        onScrollMessageToTop={() => {}}
      />
      <MessageRow
        message={{
          id: 'dollar-answer',
          role: 'assistant',
          timestamp: 1,
          source: 'transcript',
          blocks: [
            {
              type: 'text',
              text: [
                'Set $ORCA_HOME then run echo $PATH. Use `$HOME/bin:$PATH` or `$HOME/${PATH}`. In PowerShell, use `$env:PATH;$env:TEMP`.',
                'Prices: $5 + tax$ stays as written. Inline code stays literal: `echo $HOME`.',
                String.raw`Real math: the $n$th term, $x^2$, $5+2$, and \(5 + 2\).`,
                '$$5 + 2$$'
              ].join('\n\n')
            }
          ]
        }}
        expandSignal={false}
        onScrollMessageToTop={() => {}}
      />
    </div>
  )
})

export const inlineCodeSelection = defineFixture({
  width: 440,
  render: () => {
    const dark = document.documentElement.classList.contains('dark')
    return (
      <div
        className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} ${dark ? 'nc-d' : 'nc-l'} p-4`}
        style={nativeChatAppearanceStyle({ theme: dark ? 'dark' : 'light' })}
      >
        <MessageRow
          message={{
            id: 'inline-code-selection',
            role: 'assistant',
            timestamp: 0,
            source: 'transcript',
            blocks: [
              {
                type: 'text',
                text: [
                  '1. Run `echo alpha` then `echo beta` and check the output.',
                  '2. Keep `sample.txt` for the next step.',
                  '',
                  '| Step | Details |',
                  '| --- | --- |',
                  '| Sample | Copy the sample into `examples/long-inline-code-filename.txt` and verify the result with `echo done`. |',
                  '',
                  '```text',
                  'fenced code',
                  '```'
                ].join('\n')
              }
            ]
          }}
          expandSignal={false}
          onScrollMessageToTop={() => {}}
        />
      </div>
    )
  }
})

export const advisor = defineFixture({
  width: 640,
  render: () => (
    <div className="native-chat-appearance p-4">
      <MessageRow
        message={{
          id: 'advisor',
          role: 'assistant',
          timestamp: 0,
          source: 'transcript',
          blocks: [
            { type: 'tool-call', name: 'advisor', input: {}, callId: 'server', state: 'completed' },
            {
              type: 'tool-result',
              callId: 'server',
              output:
                '{"type":"advisor_redacted_result","encrypted_content":"redacted-advisor-content"}'
            }
          ]
        }}
        expandSignal
        onScrollMessageToTop={() => {}}
      />
    </div>
  ),
  interact: async (frame) => {
    const members = frame.querySelectorAll<HTMLButtonElement>(
      '[data-native-chat-tool-run-members] button[aria-expanded="false"]'
    )
    for (const member of members) {
      member.click()
    }
  }
})

export const rtlBidi = defineFixture({
  width: 640,
  render: () => (
    <div className="native-chat-appearance space-y-4 p-4">
      <MessageRow
        message={{
          id: 'rtl-user',
          role: 'user',
          timestamp: 0,
          source: 'transcript',
          blocks: [
            {
              type: 'text',
              text: 'افتح ملف `index.html` ثم أعد تشغيل Orca.'
            }
          ]
        }}
        expandSignal={false}
        onScrollMessageToTop={() => {}}
      />
      <MessageRow
        message={{
          id: 'rtl-assistant',
          role: 'assistant',
          timestamp: 1,
          source: 'transcript',
          blocks: [
            {
              type: 'text',
              text: [
                '### ملخص التغييرات',
                'افتح ملف `index.html` ثم أعد تشغيل Orca.',
                'React هو إطار عمل لبناء واجهات المستخدم.',
                '- تحقق من الإعدادات في `src/app.ts`.\n- أعد تشغيل التطبيق.\n- Run `pnpm test` to verify.',
                '> ملاحظة مهمة: يجب حفظ الملف قبل إعادة التشغيل.',
                '| الملف | الحالة |\n| --- | --- |\n| `src/app.ts` | تم التحديث |',
                'שלום עולם! בדוק את `config.json` ב-TypeScript.',
                'English paragraph stays left-to-right with `inline/path.ts`.',
                '```ts\nconst greeting = "مرحبا"\nexport default greeting\n```'
              ].join('\n\n')
            }
          ]
        }}
        expandSignal={false}
        onScrollMessageToTop={() => {}}
      />
    </div>
  )
})
