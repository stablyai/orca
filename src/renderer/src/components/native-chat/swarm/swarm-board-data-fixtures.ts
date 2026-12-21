import type {
  SwarmSnapshot,
  SwarmTarget
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import {
  createSeededSwarmMembers,
  FIXTURE_BASE_TS,
  SEEDED_MEMBER_TRANSCRIPT,
  SEEDED_SWARM_MESSAGES
} from './swarm-board-members-fixtures'
import type { UseSwarmBoardStateResult } from './use-swarm-board-state'

export const FIXTURE_TARGET: SwarmTarget = {
  kind: 'session',
  sessionId: 'fixture-swarm-session-01'
}

function svgPreviewDataUrl(label: string, accent: string, bg: string): string {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270" viewBox="0 0 480 270">',
    `<rect width="480" height="270" fill="${bg}"/>`,
    '<rect x="16" y="16" width="448" height="32" rx="6" fill="#27272a"/>',
    `<circle cx="34" cy="32" r="5" fill="${accent}"/>`,
    '<rect x="48" y="27" width="140" height="10" rx="4" fill="#52525b"/>',
    '<rect x="16" y="64" width="214" height="186" rx="8" fill="#18181b" stroke="#3f3f46"/>',
    '<rect x="246" y="64" width="218" height="86" rx="8" fill="#18181b" stroke="#3f3f46"/>',
    '<rect x="246" y="164" width="218" height="86" rx="8" fill="#18181b" stroke="#3f3f46"/>',
    `<rect x="32" y="84" width="110" height="10" rx="4" fill="${accent}"/>`,
    '<rect x="32" y="106" width="176" height="8" rx="4" fill="#52525b"/>',
    '<rect x="32" y="124" width="154" height="8" rx="4" fill="#3f3f46"/>',
    '<rect x="262" y="84" width="136" height="10" rx="4" fill="#a1a1aa"/>',
    '<rect x="262" y="106" width="170" height="8" rx="4" fill="#52525b"/>',
    `<text x="32" y="228" font-family="monospace" font-size="13" fill="#e4e4e7">${label}</text>`,
    '</svg>'
  ].join('')
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const FRAME_PREVIEWS: Record<string, string> = {
  '/brain/fixture/shot-overview-light.png': svgPreviewDataUrl(
    'Overview · Flamegraph after batching',
    '#22c55e',
    '#09090b'
  ),
  '/brain/fixture/shot-feed-dark.png': svgPreviewDataUrl(
    'Feed · Redis pipeline telemetry',
    '#3b82f6',
    '#09090b'
  )
}

export function createSeededSwarmSnapshot(options?: {
  withAttention?: boolean
  remoteAnchor?: boolean
}): SwarmSnapshot {
  const withAttention = options?.withAttention ?? false
  const remoteAnchor = options?.remoteAnchor ?? false

  return {
    id: 'fixture-swarm-01',
    title: 'Checkout Latency Audit',
    sourceAnchor: {
      backend: remoteAnchor ? 'relay-db' : 'local',
      swarmId: 'swarm-checkout-audit',
      db: remoteAnchor ? 'team-staging' : '',
      isLocal: !remoteAnchor
    },
    etag: 'fixture-etag-12',
    rosterKey: 'fixture-roster-1',
    head: 9,
    members: createSeededSwarmMembers(withAttention),
    messages: SEEDED_SWARM_MESSAGES,
    messagesOffset: 12,
    totalMessages: 19,
    nonControlCount: 18,
    firstPostTs: FIXTURE_BASE_TS + 5_000,
    channels: [
      { name: 'main', topic: 'Swarm coordination', createdBy: 'coordinator', archived: false },
      {
        name: 'perf',
        topic: 'Latency traces & flamegraphs',
        createdBy: 'coordinator',
        archived: false
      }
    ],
    edges: [
      { from: 'coordinator', to: 'api-profiler', count: 3, direct: 2, viaAll: 1 },
      { from: 'coordinator', to: 'cache-auditor', count: 3, direct: 2, viaAll: 1 },
      { from: 'api-profiler', to: 'coordinator', count: 2, direct: 2, viaAll: 0 },
      { from: 'api-profiler', to: 'cache-auditor', count: 1, direct: 1, viaAll: 0 },
      { from: 'cache-auditor', to: 'coordinator', count: 2, direct: 2, viaAll: 0 },
      { from: 'legacy-probe', to: 'coordinator', count: 1, direct: 1, viaAll: 0 }
    ],
    narrator: null,
    narratorState: 'waiting',
    view: {
      version: 1,
      asOfSeq: 9,
      updatedAt: '2026-03-15T14:24:25Z',
      headline: 'p99 dropped from 420ms to 68ms; final test pass running',
      goal: {
        title: 'Reduce checkout p99 below 100ms',
        line: 'Eliminate serial tax RPCs and verify Redis pipeline stability under peak load.'
      },
      runningSummary: 'Batched tax lookup and Redis verification complete; awaiting test pass.',
      phase: { label: 'Verification', index: 3, total: 3 },
      attention: [
        {
          id: 'att-1',
          kind: 'review',
          severity: 'med',
          title: 'Ready to merge after api-profiler finishes tests',
          why: 'Cache audit confirmed 99.4% hit rate in #9.',
          refs: [
            { seq: 8, unverified: false },
            { seq: 9, unverified: false }
          ],
          uncited: false,
          actions: [{ type: 'board_post', target: 9, label: 'See #9' }]
        }
      ],
      workstreams: [],
      threads: [],
      now: {},
      milestones: [],
      risks: [],
      reel: {
        frames: [
          {
            path: '/brain/fixture/shot-overview-light.png',
            seq: 8,
            caption: 'Flamegraph after batching'
          },
          {
            path: '/brain/fixture/shot-feed-dark.png',
            seq: 9,
            caption: 'Redis pipeline telemetry'
          }
        ]
      },
      feedbackAck: null
    },
    viewError: '',
    viewMtime: FIXTURE_BASE_TS + 265_000,
    plan: {
      goal: {
        title: 'Reduce checkout p99 below 100ms',
        line: 'Eliminate serial tax RPCs and validate Redis pipeline behavior across regions.'
      },
      tasks: {
        'legacy-probe': 'done',
        'cache-auditor': 'done',
        'api-profiler': 'active'
      },
      threads: [
        {
          id: 'latency',
          title: 'Checkout hot path',
          goal: 'Remove serial network calls in pricing and tax calculation.',
          tasks: ['api-profiler', 'cache-auditor']
        },
        {
          id: 'cleanup',
          title: 'Legacy endpoint retirement',
          goal: 'Verify zero live traffic before removing v1 checkout route.',
          tasks: ['legacy-probe']
        }
      ]
    },
    frames: [
      {
        path: '/brain/fixture/shot-overview-light.png',
        seq: 8,
        caption: 'Flamegraph after batching'
      },
      {
        path: '/brain/fixture/shot-feed-dark.png',
        seq: 9,
        caption: 'Redis pipeline telemetry'
      }
    ],
    systemAttention: withAttention
      ? [
          {
            id: 'sys-approval-1',
            kind: 'approval',
            member: 'api-profiler',
            conversationId: 'conv-worker-api-0004',
            text: 'api-profiler: Waiting for approval to run benchmark harness',
            detail: 'Command requests read-only connection to staging replay fixtures.'
          },
          {
            id: 'sys-quota-2',
            kind: 'quota',
            member: 'cache-auditor',
            conversationId: 'conv-worker-cache-0005',
            text: 'Temporary rate-limit backoff',
            detail: 'Automatically retrying after 15s cooldown.'
          }
        ]
      : []
  }
}

export function createSeededSwarmState(options?: {
  withAttention?: boolean
  remoteAnchor?: boolean
}): UseSwarmBoardStateResult {
  const snapshot = createSeededSwarmSnapshot(options)
  return {
    snapshot,
    hasSwarm: true,
    isLoading: false,
    error: null,
    hasMoreMessages: snapshot.messagesOffset > 0,
    isLoadingMoreMessages: false,
    loadOlderMessages: async () => {},
    refresh: async () => {},
    loadMemberTranscript: async () => SEEDED_MEMBER_TRANSCRIPT,
    loadFrameDataUrl: async (framePath) => FRAME_PREVIEWS[framePath] ?? null
  }
}
