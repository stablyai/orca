import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { ComposerParentWorktreePicker } from './ComposerParentWorktreePicker'

function repo(id: string, displayName: string, executionHostId?: Repo['executionHostId']): Repo {
  return {
    id,
    path: `/src/${displayName}`,
    displayName,
    badgeColor: 'var(--muted-foreground)',
    addedAt: 0,
    ...(executionHostId ? { executionHostId } : {})
  }
}

function worktree(
  id: string,
  repoId: string,
  displayName: string,
  hostId: Worktree['hostId']
): Worktree {
  return {
    id,
    instanceId: `${id}-instance`,
    repoId,
    hostId,
    path: `/src/${displayName}`,
    branch: `refs/heads/${displayName}`,
    head: 'abc123',
    isBare: false,
    isMainWorktree: false,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    comment: '',
    isUnread: false,
    isPinned: false,
    displayName,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

const upstream = { owner: 'acme', repo: 'orca' }
const local = { ...repo('orca-local', 'orca'), upstream }
const server = { ...repo('orca-server', 'orca', 'runtime:build-box'), upstream }
const docs = repo('docs', 'docs')

const openPicker = async (frame: HTMLElement): Promise<void> => {
  frame.querySelector<HTMLElement>('[role="combobox"]')?.click()
  await new Promise((resolve) => setTimeout(resolve, 200))
}

const rsm = repo('rsm', 'rsm')
const vsi = repo('vsi-system', 'vsi-system')
const eco = repo('ecomonitoring-sev', 'ecomonitoring-sev')

/** #31345: projects share workspace names like `develop`; the selected project's come first. */
export const sameNamesAcrossProjects = defineFixture({
  width: 320,
  store: {
    repos: [eco, rsm, vsi],
    worktreesByRepo: {
      [eco.id]: [worktree('eco::/src/develop', eco.id, 'develop', 'local')],
      [rsm.id]: [
        worktree('rsm::/src/develop', rsm.id, 'develop', 'local'),
        worktree('rsm::/src/feature-a', rsm.id, 'feature-a', 'local')
      ],
      [vsi.id]: [
        worktree('vsi::/src/bugfix/bg-41230', vsi.id, 'bugfix/bg-41230', 'local'),
        worktree('vsi::/src/develop', vsi.id, 'develop', 'local')
      ]
    }
  },
  render: () => (
    <ComposerParentWorktreePicker
      repoId={rsm.id}
      executionHostId="local"
      value={null}
      onChange={() => {}}
    />
  ),
  interact: openPicker
})

/** A new workspace on this Mac may nest under a paired server's; one project on both shares a heading. */
export const parentOnAnotherMachine = defineFixture({
  width: 320,
  store: {
    repos: [docs, local, server],
    worktreesByRepo: {
      [docs.id]: [worktree('docs::/src/fix-typos', docs.id, 'fix-typos', 'local')],
      [local.id]: [worktree('orca-local::/src/fix-login', local.id, 'fix-login', 'local')],
      [server.id]: [
        worktree(
          'orca-server::/work/fix-login-tests',
          server.id,
          'fix-login-tests',
          'runtime:build-box'
        )
      ]
    }
  },
  render: () => (
    <ComposerParentWorktreePicker
      repoId={local.id}
      executionHostId="local"
      value={null}
      onChange={() => {}}
    />
  ),
  interact: openPicker
})
