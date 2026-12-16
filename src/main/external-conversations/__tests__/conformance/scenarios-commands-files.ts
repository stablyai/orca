// Commands, files, and health conformance scenarios (design section 5.3, rows 13, 22, 23, 33).
import type { ConformanceScenario } from './contract'

const TWENTY_FIVE_MB = 25 * 1024 * 1024

export const COMMAND_FILE_HEALTH_SCENARIOS: readonly ConformanceScenario[] = [
  {
    id: 'commands.slash-stop',
    group: 'commands',
    title: '/stop cancels the active turn without forwarding /stop to the agent',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Start long indexing task'
      },
      {
        kind: 'inbound_message',
        id: 'm2',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: '/stop'
      }
    ],
    expect: [
      { kind: 'seam_cancelled', exactCount: 1 },
      { kind: 'seam_message_count', count: 1 }
    ]
  },
  {
    id: 'commands.stop-word',
    group: 'commands',
    title: 'plain "stop" cancels the active turn without forwarding it to the agent',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Start long indexing task'
      },
      {
        kind: 'inbound_message',
        id: 'm2',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'stop'
      }
    ],
    expect: [
      { kind: 'seam_cancelled', exactCount: 1 },
      { kind: 'seam_message_count', count: 1 }
    ]
  },
  {
    id: 'commands.slash-help',
    group: 'commands',
    title: '/help answers with command help without starting an agent turn',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: '/help'
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 0 },
      { kind: 'outbound_notice', noticeKind: 'command_reply', count: 1 }
    ]
  },
  {
    id: 'commands.slash-status',
    group: 'commands',
    title: '/status reports bot status without starting an agent turn',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: '/status'
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 0 },
      { kind: 'outbound_notice', noticeKind: 'command_reply', count: 1 }
    ]
  },
  {
    id: 'commands.slash-new',
    group: 'commands',
    title: '/new starts a fresh conversation without forwarding /new as a prompt',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'First topic'
      },
      {
        kind: 'inbound_message',
        id: 'm2',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: '/new'
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 1 },
      { kind: 'outbound_notice', noticeKind: 'command_reply', count: 1 }
    ]
  },
  {
    id: 'commands.unknown-slash-passthrough',
    group: 'commands',
    title: 'unknown /command goes to the agent untouched',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: '/review-pr 42'
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 1 },
      { kind: 'seam_received', textIncludes: '/review-pr 42', exactText: true }
    ]
  },
  {
    id: 'files.image-in-attached',
    group: 'files',
    title: 'inbound image is downloaded and attached to the agent turn',
    needs: ['fileIn'],
    fallback: 'admission.owner-dm',
    steps: [
      {
        kind: 'inbound_message',
        id: 'img_1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Inspect this screenshot',
        attachment: { kind: 'image', name: 'chart.png', sizeBytes: 40 }
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 1 },
      { kind: 'seam_received', textIncludes: 'Inspect this screenshot', hasImage: true }
    ]
  },
  {
    id: 'files.oversized-file-notice',
    group: 'files',
    title: 'file over 20 MB is skipped with an oversized-file notice',
    needs: ['fileIn'],
    fallback: 'admission.owner-dm',
    steps: [
      {
        kind: 'inbound_message',
        id: 'big_1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Analyze heap dump',
        attachment: { kind: 'file', name: 'heap.bin', sizeBytes: TWENTY_FIVE_MB }
      }
    ],
    expect: [{ kind: 'outbound_notice', noticeKind: 'oversized_file', contains: '20 MB' }]
  },
  {
    id: 'files.text-not-blocked-by-slow-download',
    group: 'files',
    title: 'plain text sent during a slow file download reaches the agent without waiting',
    needs: ['fileIn'],
    fallback: 'delivery.mid-turn-steering',
    steps: [
      {
        kind: 'inbound_message',
        id: 'slow_1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Upload with slow download',
        attachment: { kind: 'image', name: 'slow.png', sizeBytes: 40, slow: true }
      },
      {
        kind: 'inbound_message',
        id: 'fast_2',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Urgent steering message'
      },
      {
        kind: 'release_download',
        messageId: 'slow_1',
        expectFastText: 'Urgent steering message'
      }
    ],
    expect: [
      {
        kind: 'seam_received_before_download_released',
        textIncludes: 'Urgent steering message',
        downloadMessageId: 'slow_1'
      }
    ]
  },
  {
    id: 'files.file-out-reply',
    group: 'files',
    title: 'bot reply --file drains queued text and delivers images and files',
    needs: ['fileOut'],
    fallback: 'admission.owner-dm',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm_file_out',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Send the chart and report'
      },
      {
        kind: 'agent_bot_reply_files',
        conversation: 'dm_owner',
        replyId: 'rep_files_1',
        text: 'Here are the chart and report.',
        files: [
          { kind: 'image', name: 'chart.png', content: 'png' },
          { kind: 'file', name: 'report.pdf', content: '%PDF-1.4 sample' }
        ],
        turnId: 1
      }
    ],
    expect: [
      { kind: 'outbound_answer_count', count: 1, contains: 'Here are the chart and report.' },
      { kind: 'outbound_files', count: 2, kinds: ['image', 'file'] }
    ]
  },
  {
    id: 'health.second-consumer-conflict',
    group: 'health',
    title: 'a second consumer taking events raises health conflict',
    needs: ['remoteConsumer'],
    fallback: 'admission.owner-dm',
    steps: [{ kind: 'simulate_conflict' }],
    expect: [{ kind: 'health_state', state: 'conflict' }]
  }
]
