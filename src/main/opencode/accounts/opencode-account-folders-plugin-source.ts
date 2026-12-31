import { OPENCODE_ACCOUNT_FOLDERS_ENV } from '#shared/agent-launch/environment/opencode-account-folders-environment'

/**
 * OpenCode 2 reads its folders once, before it loads plugins, so putting the user's back afterwards
 * reaches only what it starts. Server part only: the terminal screen restarts the service from its own env.
 */
export function getOpenCodeAccountFoldersPluginSource(): string {
  return [
    `const ACCOUNT_FOLDERS_ENV = "${OPENCODE_ACCOUNT_FOLDERS_ENV}";`,
    '',
    'function readAccountFolders(environment) {',
    '  try {',
    '    const folders = JSON.parse(environment[ACCOUNT_FOLDERS_ENV]);',
    '    return typeof folders?.configPath === "string" ? folders : null;',
    '  } catch {',
    '    return null;',
    '  }',
    '}',
    '',
    '// Replaces only the value Orca set.',
    'function restoreUserValue(environment, name, orcaValue, userValue) {',
    '  if (environment[name] !== orcaValue) return;',
    '  if (typeof userValue === "string") environment[name] = userValue;',
    '  else delete environment[name];',
    '}',
    '',
    'function restoreFolders(environment, folders) {',
    '  restoreUserValue(environment, "XDG_DATA_HOME", folders.accountDataHome, folders.userDataHome);',
    '  restoreUserValue(environment, "XDG_STATE_HOME", folders.accountStateHome, folders.userStateHome);',
    '}',
    '',
    '// The terminal screen sends its own environment with each command.',
    'function restoreShellEnvironment(environment) {',
    '  const folders = readAccountFolders(environment);',
    '  if (!folders) return;',
    '  restoreFolders(environment, folders);',
    '  restoreUserValue(environment, "OPENCODE_DB", "opencode.db", folders.userDatabase);',
    '  restoreUserValue(environment, "OPENCODE_CONFIG", folders.configPath, null);',
    '  delete environment[ACCOUNT_FOLDERS_ENV];',
    '}',
    '',
    'const serverFolders = readAccountFolders(process.env);',
    'if (serverFolders) restoreFolders(process.env, serverFolders);',
    '',
    'export default {',
    '  id: "orca-opencode-account-folders",',
    '  setup: async (context) => {',
    '    const registration = await context.shell?.hook?.("create.before", (event) => {',
    '      if (event?.env) restoreShellEnvironment(event.env);',
    '    });',
    '    return () => registration?.dispose?.();',
    '  },',
    '};',
    ''
  ].join('\n')
}
