import type React from 'react'
import type { AppState } from '@/store/types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMovePreview } from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveBlockerView } from './WslMoveBlockerList'
import { WslMovePreviewBody, wslMoveNotMovingLines } from './WslMovePreviewBody'

const LONG_PATH =
  'C:\\Users\\dev\\workspaces\\acme_platform\\services\\billing_reconciliation_worker\\src\\invoice_export_ledger.ts'

const DIALOG_CONTENT_WIDTH = 464

const PREVIEW_LEAVING_TWO: WslMovePreview = {
  outcome: 'ready',
  distro: 'Ubuntu',
  repoIds: ['billing'],
  folderWorkspaceIds: [],
  changed: [],
  heldByHost: [],
  refused: [
    {
      kind: 'repo',
      id: 'storefront',
      reason: 'saved-state-blocked',
      details: [
        "1 automations can't move with this project yet.",
        "The host won't show which of its workspaces are nested with those in billing"
      ],
      hostPath: '/home/dev/storefront'
    },
    {
      kind: 'folder-workspace',
      id: 'notes',
      reason: 'saved-state-blocked',
      hostPath: '/home/dev/notes'
    },
    { kind: 'repo', id: 'docs', reason: 'host-path-conflict', hostPath: '/home/dev/docs' }
  ],
  blockers: []
}

export const longPathRefusal = defineFixture({
  width: DIALOG_CONTENT_WIDTH,
  store: {
    settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' },
    wslBridgeOffline: true
  },
  render: () => (
    <WslMovePreviewBody
      distro="Ubuntu"
      rows={[{ kind: 'repo', id: 'billing', name: 'billing' }]}
      selected={[{ kind: 'repo', id: 'billing' }]}
      counts={null}
      preview={{
        outcome: 'refused',
        code: 'wsl_move_export_incomplete',
        reasons: [
          `unsaved changes to ${LONG_PATH} in C:\\Users\\dev\\workspaces\\acme_platform\\services\\billing_reconciliation_worker: save or discard them`
        ]
      }}
      notMoving={[]}
      notMovingRefused={false}
      blockers={[]}
      onToggle={() => undefined}
      onSkip={() => undefined}
      onRecheck={() => undefined}
      onStart={() => undefined}
      onClose={() => undefined}
    />
  )
})

const localRepo = (id: string): Repo => ({
  id,
  path: `\\\\wsl.localhost\\Ubuntu\\home\\dev\\${id}`,
  displayName: id,
  badgeColor: '',
  addedAt: 1
})

const LEFT_OUT_STORE: Partial<AppState> = {
  settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' },
  repos: ['billing', 'storefront', 'docs'].map(localRepo),
  folderWorkspaces: [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the list reads.
    {
      id: 'notes',
      name: 'notes',
      folderPath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\notes'
    } as FolderWorkspace
  ],
  runtimeEnvironments: [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields that make it Ubuntu's host.
    {
      id: 'wsl:ubuntu',
      name: 'Ubuntu',
      orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
    } as PublicKnownRuntimeEnvironment
  ]
}

const PreviewLeavingProjects = ({ preview }: { preview: WslMovePreview }): React.JSX.Element => (
  <WslMovePreviewBody
    distro="Ubuntu"
    rows={[{ kind: 'repo', id: 'billing', name: 'billing' }]}
    selected={[{ kind: 'repo', id: 'billing' }]}
    counts={{ projects: 1, workspaces: 2, terminals: 3, chats: 1 }}
    preview={preview}
    notMoving={wslMoveNotMovingLines(preview, (ref) => ref.id, 'Ubuntu')}
    notMovingRefused
    blockers={[]}
    onToggle={() => undefined}
    onSkip={() => undefined}
    onRecheck={() => undefined}
    onStart={() => undefined}
    onClose={() => undefined}
  />
)

export const tooMuchForOneMove = defineFixture({
  width: DIALOG_CONTENT_WIDTH,
  store: LEFT_OUT_STORE,
  render: () => (
    <WslMovePreviewBody
      distro="Ubuntu"
      rows={['billing', 'storefront', 'docs'].map((id) => ({ kind: 'repo', id, name: id }))}
      selected={['billing', 'storefront'].map((id) => ({ kind: 'repo', id }))}
      tooMuchForOneMove
      counts={{ projects: 2, workspaces: 14, terminals: 9, chats: 3 }}
      preview={{ ...PREVIEW_LEAVING_TWO, repoIds: ['billing', 'storefront'], refused: [] }}
      notMoving={[]}
      notMovingRefused={false}
      blockers={[]}
      onToggle={() => undefined}
      onSkip={() => undefined}
      onRecheck={() => undefined}
      onStart={() => undefined}
      onClose={() => undefined}
    />
  )
})

export const projectsLeftForSavedState = defineFixture({
  width: DIALOG_CONTENT_WIDTH,
  store: LEFT_OUT_STORE,
  render: () => <PreviewLeavingProjects preview={PREVIEW_LEAVING_TWO} />
})

export const relayedPhonesLoseProjects = defineFixture({
  width: DIALOG_CONTENT_WIDTH,
  store: LEFT_OUT_STORE,
  render: () => (
    <PreviewLeavingProjects
      preview={{ ...PREVIEW_LEAVING_TWO, refused: [], relayedPhonesLoseProjects: true }}
    />
  )
})

const PREVIEW_WITH_OUTSIDE_FOLDERS: WslMovePreview = {
  ...PREVIEW_LEAVING_TWO,
  refused: [
    {
      kind: 'repo',
      id: 'storefront',
      reason: 'mixed-locations',
      outsideFolders: { worktreeLocation: 'C:\\Users\\dev\\trees', folders: [] }
    },
    {
      kind: 'repo',
      id: 'docs',
      reason: 'mixed-locations',
      outsideFolders: {
        worktreeLocation: 'C:\\Users\\dev\\trees',
        folders: [LONG_PATH, 'D:\\work\\docs-2', 'D:\\work\\docs-3', 'D:\\work\\docs-4']
      },
      hostPath: '/home/dev/docs'
    }
  ]
}

export const projectsWithOutsideFolders = defineFixture({
  width: DIALOG_CONTENT_WIDTH,
  store: LEFT_OUT_STORE,
  render: () => <PreviewLeavingProjects preview={PREVIEW_WITH_OUTSIDE_FOLDERS} />
})

export const projectWithWorktreesOnDrive = defineFixture({
  width: DIALOG_CONTENT_WIDTH,
  store: LEFT_OUT_STORE,
  render: () => (
    <PreviewLeavingProjects
      preview={{
        ...PREVIEW_WITH_OUTSIDE_FOLDERS,
        refused: [
          {
            kind: 'repo',
            id: 'docs',
            reason: 'mixed-locations',
            outsideFolders: {
              folders: ['login', 'search', 'billing', 'emails', 'imports'].map(
                (name) => `C:\\work\\docs-${name}`
              )
            },
            hostPath: '/home/dev/docs'
          }
        ]
      }}
    />
  )
})

const WORK_IN_THE_WAY: WslMoveBlockerView[] = [
  {
    blocker: {
      kind: 'process-running',
      ids: ['tab-1:leaf-1'],
      actions: ['end', 'skip-project']
    },
    projects: [{ kind: 'repo', id: 'billing', name: 'billing' }]
  },
  {
    blocker: {
      kind: 'agent-working',
      ids: ['chat-1'],
      actions: ['wait', 'end', 'skip-project'],
      chats: [{ sessionId: 'chat-1', workspaceId: 'billing', title: 'Fix the invoice export' }]
    },
    projects: [{ kind: 'repo', id: 'storefront', name: 'storefront' }]
  },
  {
    blocker: {
      kind: 'unverifiable',
      ids: ['tab-2:leaf-1', 'pty:billing@@1'],
      actions: ['wait', 'skip-project'],
      causes: { 'tab-2:leaf-1': 'no_shell', 'pty:billing@@1': 'no_pane' }
    },
    projects: []
  }
]

export const workInTheWay = defineFixture({
  width: DIALOG_CONTENT_WIDTH,
  store: LEFT_OUT_STORE,
  render: () => (
    <WslMovePreviewBody
      distro="Ubuntu"
      rows={[
        { kind: 'repo', id: 'billing', name: 'billing' },
        { kind: 'repo', id: 'storefront', name: 'storefront' }
      ]}
      selected={[
        { kind: 'repo', id: 'billing' },
        { kind: 'repo', id: 'storefront' }
      ]}
      counts={{ projects: 2, workspaces: 2, terminals: 3, chats: 1 }}
      preview={{
        ...PREVIEW_LEAVING_TWO,
        refused: [],
        blockers: WORK_IN_THE_WAY.map(({ blocker }) => blocker),
        usableUntilRestart: true
      }}
      notMoving={[]}
      notMovingRefused={false}
      blockers={WORK_IN_THE_WAY}
      onToggle={() => undefined}
      onSkip={() => undefined}
      onRecheck={() => undefined}
      onStart={() => undefined}
      onClose={() => undefined}
    />
  )
})

export const failedCheck = defineFixture({
  width: DIALOG_CONTENT_WIDTH,
  store: LEFT_OUT_STORE,
  render: () => (
    <WslMovePreviewBody
      distro="Ubuntu"
      rows={[{ kind: 'repo', id: 'billing', name: 'billing' }]}
      selected={[{ kind: 'repo', id: 'billing' }]}
      counts={null}
      preview={{ outcome: 'refused', code: 'wsl_move_unavailable', detail: 'preview-failed' }}
      notMoving={[]}
      notMovingRefused={false}
      blockers={[]}
      onToggle={() => undefined}
      onSkip={() => undefined}
      onRecheck={() => undefined}
      onStart={() => undefined}
      onClose={() => undefined}
    />
  )
})
