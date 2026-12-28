import { Archive } from 'lucide-react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { BotWorkerArchivePreviewBody } from './BotWorkerArchiveDialog'
import type { BotWorkerArchiveModalRequest } from '@/lib/bot-worker-archive-modal'
import type { BotWorkerArchiveReadResult } from '#shared/bots/work/bot-worker-archive'

const baseRequest: BotWorkerArchiveModalRequest = {
  botId: 'bot-fixture',
  hostId: 'local',
  dispatchId: 'disp_88729_attempt_2',
  title: 'Investigate checkout cleanup regression',
  branch: 'fix/checkout-cleanup',
  worktreeId: 'repo::/worktrees/cleanup-attempt-2'
}

function Frame({
  request,
  result
}: {
  request: BotWorkerArchiveModalRequest
  result: BotWorkerArchiveReadResult
}) {
  return (
    <div className="flex h-[560px] w-[680px] flex-col gap-3 rounded-lg border border-floating-border bg-dialog-surface p-6 text-foreground shadow-floating">
      <div className="flex shrink-0 flex-col gap-1.5">
        <h2 className="truncate text-lg leading-snug font-semibold">
          {result.attempt?.title ?? request.title}
        </h2>
        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
          <Badge variant="outline">
            <Archive className="size-3" aria-hidden />
            Read-only
          </Badge>
          <code className="rounded-full bg-secondary px-2 py-0.5 font-mono text-2xs text-secondary-foreground">
            {request.dispatchId}
          </code>
          <span className="font-mono">{request.branch}</span>
          {result.attempt?.provider ? <span>· {result.attempt.provider}</span> : null}
          {result.attempt?.workerState ? <span>· {result.attempt.workerState}</span> : null}
          <span>· Worktree removed</span>
        </div>
      </div>
      <BotWorkerArchivePreviewBody request={request} state={{ kind: 'loaded', result }} />
      <div className="flex shrink-0 items-center border-t border-border pt-3">
        <span className="mr-auto text-2xs text-muted-foreground">
          Preview only. No worktree is recreated and no worker is restarted.
        </span>
        <Button type="button" variant="ghost" size="sm">
          Close
        </Button>
      </div>
    </div>
  )
}

export const ClippedTranscript = defineFixture({
  width: 760,
  render: () => (
    <div className="flex items-center justify-center bg-background p-6">
      <Frame
        request={baseRequest}
        result={{
          status: 'transcript',
          completeness: 'clipped',
          attempt: {
            dispatchId: baseRequest.dispatchId,
            taskId: 'task_cleanup_2',
            title: baseRequest.title,
            branch: baseRequest.branch,
            worktreeId: baseRequest.worktreeId,
            workerState: 'succeeded',
            startedAt: Date.parse('2026-12-28T10:00:00Z'),
            settledAt: Date.parse('2026-12-28T10:12:00Z'),
            provider: 'claude'
          },
          messages: [
            {
              id: 'm1',
              role: 'user',
              source: 'transcript',
              timestamp: Date.parse('2026-12-28T10:00:10Z'),
              blocks: [
                {
                  type: 'text',
                  text: 'Trace why the cleanup job removed the temporary worktree while leaving the parent Bot chat link dead.'
                }
              ]
            },
            {
              id: 'm2',
              role: 'assistant',
              source: 'transcript',
              timestamp: Date.parse('2026-12-28T10:04:22Z'),
              blocks: [
                {
                  type: 'tool-call',
                  name: 'read_file',
                  input: { path: 'src/renderer/src/lib/open-orchestration-worker.ts' }
                },
                {
                  type: 'text',
                  text: 'The fallback only checks local raw transcript files and fails once the worktree is gone. Route gone Bot worker links to the authorized read-only archive preview keyed by dispatch ID.'
                }
              ]
            }
          ],
          cursor: null,
          hasMore: false,
          clipping: ['transcript_payload'],
          warnings: [
            'Older transcript messages were omitted from this page.',
            'Oversized transcript text was clipped.'
          ],
          fallbackReason: null
        }}
      />
    </div>
  )
})

export const TerminalOnly = defineFixture({
  width: 760,
  render: () => (
    <div className="flex items-center justify-center bg-background p-6">
      <Frame
        request={{ ...baseRequest, dispatchId: 'disp_88729_term_1' }}
        result={{
          status: 'terminal-only',
          completeness: 'clipped',
          attempt: {
            dispatchId: 'disp_88729_term_1',
            taskId: 'task_term_1',
            title: 'Run release smoke check',
            branch: 'fix/checkout-cleanup',
            worktreeId: 'repo::/worktrees/cleanup-attempt-1',
            workerState: 'succeeded',
            startedAt: Date.parse('2026-12-28T09:10:00Z'),
            settledAt: Date.parse('2026-12-28T09:14:00Z'),
            provider: null
          },
          lines: [
            '$ pnpm check:changed',
            'Checking 6 changed files...',
            'typecheck: OK',
            'tests: 14 passed (0 failed)'
          ],
          draft: null,
          truncated: true,
          cursor: null,
          hasMore: false,
          clipping: ['terminal_buffer'],
          warnings: ['Session transcript was not reported; showing saved terminal tail.'],
          fallbackReason: 'session_not_reported'
        }}
      />
    </div>
  )
})

export const UnavailableDeleted = defineFixture({
  width: 760,
  render: () => (
    <div className="flex items-center justify-center bg-background p-6">
      <Frame
        request={{ ...baseRequest, dispatchId: 'disp_88729_deleted' }}
        result={{
          status: 'unavailable',
          reason: 'chat_deleted',
          dispatchId: 'disp_88729_deleted',
          attempt: null,
          message: 'This worker conversation was deleted.'
        }}
      />
    </div>
  )
})
