import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { SessionActionMenuItems } from './AiVaultSessionActionMenuItems'

const session: AiVaultSession = {
  id: 'history-row',
  executionHostId: 'local',
  agent: 'omp',
  sessionId: 'fixture-provider',
  title: 'Example conversation',
  cwd: '/example',
  branch: null,
  model: null,
  filePath: '/example/fixture-provider.jsonl',
  codexHome: null,
  createdAt: null,
  updatedAt: null,
  modifiedAt: '2026-01-01T00:00:00Z',
  messageCount: 2,
  totalTokens: 0,
  previewMessages: [],
  queuedMessageCount: 0,
  subagentTranscriptCount: 0,
  resumeCommand: '',
  subagent: null
}
const noop = () => {}
function historyMenu(row: AiVaultSession) {
  return defineFixture({
    width: 340,
    render: () => (
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>Session actions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <SessionActionMenuItems
            session={row}
            resumeLabel="Resume"
            resumeDisabled={false}
            onResume={noop}
            showJumpToWorktree={false}
            onCopyId={noop}
            deleteBlockedReason={null}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    )
  })
}
export const provider = historyMenu(session)
export const journal = historyMenu({
  ...session,
  structuredSession: { sessionId: 'fixture-chat', workspaceId: 'wt-1' }
})
