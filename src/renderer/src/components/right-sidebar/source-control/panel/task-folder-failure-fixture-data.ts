// Sample failure state shared by the multi-repo Source Control fixtures.
import { repoActionFailure, type TaskFolderActionFailure } from './task-folder-action-failure'
import type { TaskFolderRecoveryAi } from './TaskFolderRecoveryNotice'

export const TASK_ROOT = '/home/dev/workspaces/demo-task'

export const RECOVERY_AI: TaskFolderRecoveryAi = {
  activeRepo: null,
  activeWorktreeId: 'task-folder-fixture',
  activeGroupId: undefined,
  activeConnectionId: null,
  activeSourceControlLaunchPlatform: 'linux',
  sourceControlAiActionsVisible: true,
  getLaunchActionRecipe: () => ({
    resolvedChoiceSources: { canonicalAgentId: undefined, literalKeys: [] }
  }),
  saveLaunchActionDefault: async () => {},
  openSourceControlAiSettings: () => {}
}

const HOOK_OUTPUT = [
  'husky - pre-commit hook exited with code 1 (error)',
  '> acme-app@1.0.0 lint',
  '> oxlint src',
  '',
  ...Array.from(
    { length: 40 },
    (_, index) => `  x eslint(no-unused-vars): 'value${index}' is declared but never used`
  ),
  'Found 0 warnings and 40 errors.'
].join('\n')

const LOCK_OUTPUT = [
  'error MSB3027: Could not copy "obj/Debug/net8.0/AcmeApi.dll" to "bin/Debug/net8.0/AcmeApi.dll". Exceeded retry count of 10. Failed.',
  'error MSB3021: Unable to copy file "obj/Debug/net8.0/AcmeApi.dll" to "bin/Debug/net8.0/AcmeApi.dll". The process cannot access the file because it is being used by another process.',
  'The file is locked by: "AcmeApi (48213)"',
  'husky - pre-commit hook exited with code 1 (error)'
].join('\n')

export const REJECTED_PUSH_OUTPUT = [
  'To github.com:acme/acme-app.git',
  ' ! [rejected]        feat/demo-sync -> feat/demo-sync (fetch first)',
  "error: failed to push some refs to 'github.com:acme/acme-app.git'",
  'hint: Updates were rejected because the remote contains work that you do not',
  'hint: have locally. Integrate the remote changes (e.g. git pull ...) before pushing again.'
].join('\n')

export function actionFailure(
  action: TaskFolderActionFailure['action'],
  repoNames: readonly string[],
  outputs: readonly string[]
): TaskFolderActionFailure {
  return {
    action,
    commitMessage: 'feat: sync demo',
    repositories: repoNames.map((name, index) =>
      repoActionFailure(
        {
          rootPath: `${TASK_ROOT}/${name}`,
          relativePath: name,
          displayName: name,
          branch: 'feat/demo-sync'
        },
        [],
        outputs[index % outputs.length]
      )
    )
  }
}

export function commitFailure(repoNames: readonly string[]): TaskFolderActionFailure {
  return actionFailure('commit', repoNames, [HOOK_OUTPUT, LOCK_OUTPUT])
}
