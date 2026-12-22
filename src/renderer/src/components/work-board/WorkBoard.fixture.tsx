import { defineFixture } from '../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '../../i18n/i18n'
import type {
  PersistantManagementSummary,
  PersistantWorkBoardItem
} from '../../../../shared/orchestration/persistant-work-board'
import { WorkBoard, type WorkBoardProps } from './WorkBoard'

const NOW = Date.UTC(2026, 11, 21, 10, 0)
const MIN = 60_000

function item(
  id: string,
  project: string | null,
  title: string,
  group: PersistantWorkBoardItem['group'],
  extra: Partial<PersistantWorkBoardItem> = {}
): PersistantWorkBoardItem {
  return {
    work: {
      id,
      project,
      title,
      objective: title,
      acceptance: '',
      authority: '',
      state: 'active',
      ownerDispatchId: null,
      revision: 1,
      createdAt: NOW - 90 * MIN,
      updatedAt: NOW - 30 * MIN
    },
    group,
    sessionIds: [`session-${id}`],
    workers: { total: 0, running: 0, failed: 0 },
    progress: null,
    decisions: [],
    evidence: { tasks: [], dispatches: [], decisions: [], authorityEvents: [] },
    lastActivityAt: NOW - 30 * MIN,
    ...extra
  }
}

function props(zh: boolean): WorkBoardProps {
  const text = (en: string, cn: string) => (zh ? cn : en)
  return {
    now: NOW,
    summary: {
      generatedAt: NOW,
      total: 4,
      running: 2,
      needsYou: 1,
      blocked: 0,
      failed: 0,
      completed: 1,
      stale: 0,
      topAttention: []
    } satisfies PersistantManagementSummary,
    knowledge: [],
    unavailable: false,
    projects: ['Atlas', 'Orbit', 'Helpdesk'],
    projectLabel: (p) => p,
    current: { title: text('Pricing cards', '定价卡片改版'), workTitle: null },
    questions: [
      {
        key: 'q1',
        workId: null,
        title: text('Migration chat', '数据迁移会话'),
        question: text(
          'The staging database has 3 rows that fail the new constraint. Delete them or keep the old check?',
          '预发库里有 3 行数据不满足新约束，是删掉，还是先保留旧的校验？'
        ),
        since: NOW - 12 * MIN
      }
    ],
    items: [
      item('a', 'Atlas', text('Pricing cards', '定价卡片改版'), 'needs-you', {
        decisions: [
          {
            id: 'g1',
            question: text(
              'Keep the legacy Team plan on the new cards?',
              '旧的「团队版」套餐要不要保留在新卡片里？'
            ),
            options: text('Keep|Retire', '保留|下线').split('|')
          }
        ],
        workers: { total: 3, running: 2, failed: 0 },
        lastActivityAt: NOW - 4 * MIN
      }),
      item('b', 'Orbit', text('Model tier selector', '后端模型分级'), 'running', {
        workers: { total: 3, running: 3, failed: 0 },
        progress: {
          text: text('Tests pass; waiting for review', '测试通过，等待复核'),
          at: NOW - 2 * MIN
        },
        lastActivityAt: NOW - 2 * MIN
      }),
      item('c', 'Helpdesk', text('Draft quality eval', '草稿质量评测'), 'running', {
        workers: { total: 1, running: 1, failed: 0 },
        progress: { text: text('40 of 120 cases scored', '已评 40/120 条'), at: NOW - 25 * MIN },
        lastActivityAt: NOW - 25 * MIN
      }),
      item('d', 'Orbit', text('Restore slide templates', 'PPT 模板恢复'), 'done', {
        workers: { total: 2, running: 0, failed: 0 },
        progress: {
          text: text('Reviewed; PR #212 merged', '已复核，PR #212 已合并'),
          at: NOW - 80 * MIN
        },
        lastActivityAt: NOW - 80 * MIN
      })
    ],
    canOpen: () => true,
    onOpenWork: () => undefined,
    onOpenQuestion: () => undefined,
    onResolveDecision: async () => true,
    onArchive: () => undefined,
    onCreate: async () => true,
    onCreateKnowledge: async () => true,
    onArchiveKnowledge: async () => undefined
  }
}

function Frame({ zh }: { zh: boolean }): React.JSX.Element {
  return (
    <div className="flex h-[560px] flex-col bg-background">
      <WorkBoard {...props(zh)} />
    </div>
  )
}

export const english = defineFixture({ width: 320, render: () => <Frame zh={false} /> })

export const chinese = defineFixture({
  width: 320,
  render: () => <Frame zh />,
  interact: async () => {
    await setRendererUiLanguage('zh')
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})
