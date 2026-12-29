import { existsSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// On macOS, first launch of a new executable can outlast the SSH probe itself.
export function writeSshTestClient(path: string, script: string): void {
  writeFileSync(`${path}.script`, script, { mode: 0o600 })
  if (!existsSync(path)) {
    symlinkSync(join(import.meta.dirname, 'ssh-client.test-fixture.sh'), path)
  }
}
