import { translate } from '@/i18n/i18n'

export type DiffLine = { kind: 'ctx' | 'add' | 'rem'; t: string }
export type Hunk = {
  header: string
  oldStart: number
  newStart: number
  lines: DiffLine[]
}

export const HUNKS: readonly Hunk[] = [
  {
    header: '@@ -42,5 +42,7 @@ export function applyMigration(db, version) {',
    oldStart: 42,
    newStart: 42,
    lines: [
      { kind: 'ctx', t: '  const ctx = beginTx(db)' },
      { kind: 'rem', t: '    runStep(ctx, "schema", version)' },
      { kind: 'add', t: '    await runStep(ctx, "schema", version)' },
      { kind: 'add', t: '    await runStep(ctx, "backfill", version)' },
      { kind: 'ctx', t: '    commit(ctx)' }
    ]
  },
  {
    header: '@@ -88,3 +90,4 @@ function backfillUsers(rows) {',
    oldStart: 88,
    newStart: 90,
    lines: [
      { kind: 'ctx', t: '  for (const row of rows) {' },
      { kind: 'rem', t: '    db.exec(sql, row)' },
      { kind: 'add', t: '    if (!row.tier) continue' },
      { kind: 'add', t: '    db.exec(sql, [row.tier, row.id])' }
    ]
  }
]

export const NOTE_TARGETS: readonly {
  hunk: number
  lineIdx: number
  body: string
  summary: string
}[] = [
  {
    hunk: 0,
    lineIdx: 2,
    get body() {
      return translate(
        'auto.components.feature.wall.reviewStoryboard.note0Body',
        'Backfill must run before commit if schema assumes new columns.'
      )
    },
    get summary() {
      return translate(
        'auto.components.feature.wall.reviewStoryboard.note0Summary',
        'Sequence schema → backfill before commit'
      )
    }
  },
  {
    hunk: 1,
    lineIdx: 2,
    get body() {
      return translate(
        'auto.components.feature.wall.reviewStoryboard.note1Body',
        'Silently skipping rows — log the count or surface it in the result.'
      )
    },
    get summary() {
      return translate(
        'auto.components.feature.wall.reviewStoryboard.note1Summary',
        'Log skipped rows in result'
      )
    }
  }
]

export function getCommitMsg(): string {
  return translate(
    'auto.components.feature.wall.reviewStoryboard.commitMsg',
    'Run schema + backfill steps in order during migration'
  )
}

export function getPrTitle(): string {
  return translate(
    'auto.components.feature.wall.reviewStoryboard.prTitle',
    'Run schema + backfill in order during migration'
  )
}

export function getPrBody(): string {
  return translate(
    'auto.components.feature.wall.reviewStoryboard.prBody',
    'Awaits schema before backfill so commits stay in order. Skips rows with no tier on reruns.'
  )
}

export const SHIP_FILES: readonly string[] = ['migrate.ts', 'backfill-users.ts', 'migrate.test.ts']

export const PANEL_WIDTH = 480
export const PANEL_HEIGHT = 416
