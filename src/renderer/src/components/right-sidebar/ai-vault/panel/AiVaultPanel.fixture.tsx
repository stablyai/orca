import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import AiVaultPanel from './AiVaultPanel'

const cwd = '/repo'
const scannedAt = '2026-12-01T00:00:00Z'

export const sharedDirectory = defineFixture({
  width: 420,
  store: {
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'a', name: 'Planning', folderPath: cwd }),
      makeFolderWorkspace({ id: 'b', name: 'Design', folderPath: cwd })
    ]
  },
  setup: () => {
    window.api.aiVault.listSessions = async () => ({
      scannedAt,
      issues: [],
      sessions: [
        {
          id: 'local:claude:cli',
          sessionId: 'cli',
          agent: 'claude',
          executionHostId: 'local',
          title: 'CLI conversation',
          cwd,
          filePath: '/history/cli.jsonl',
          branch: null,
          model: null,
          codexHome: null,
          createdAt: null,
          updatedAt: null,
          modifiedAt: scannedAt,
          messageCount: 1,
          totalTokens: 0,
          previewMessages: [],
          queuedMessageCount: 0,
          subagentTranscriptCount: 0,
          resumeCommand: '',
          subagent: null
        }
      ]
    })
  },
  render: () => (
    <div className="h-96">
      <ConfirmationDialogProvider>
        <AiVaultPanel />
      </ConfirmationDialogProvider>
    </div>
  )
})
