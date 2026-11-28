// A hook's repo-locating Git env would aim real-Git suites and E2E repo seeding at the outer repo; keep GIT_EXEC_PATH and config, which the compat lane sets.
// GIT_CONFIG retargets plain `git config` writes; GIT_CONFIG_GLOBAL/SYSTEM and -c (COUNT/PARAMETERS) stay, since seeding never writes through them.
for (const name of [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_QUARANTINE_PATH',
  'GIT_CONFIG'
]) {
  delete process.env[name]
}
