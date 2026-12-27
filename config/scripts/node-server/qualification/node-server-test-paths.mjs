export const REQUIRED_TEST_INPUTS_ENV = 'ORCA_REQUIRED_TEST_INPUTS'

export function nodeServerTestPaths() {
  return [
    'src/main/persistence/profile-state',
    'src/main/sqlite',
    // The orcad server's identity and stop path, which Windows SSH hosts rely on.
    'src/main/orcad/instance-lock/orcad-instance-lock.test.ts'
  ]
}
