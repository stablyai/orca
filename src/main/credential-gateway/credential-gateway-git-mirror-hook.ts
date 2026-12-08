import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MirrorGit } from './credential-gateway-git-mirror'

// Every ref but the launch's own branch is refused; deletes and non-fast-forwards by config.
const PRE_RECEIVE = `#!/bin/sh
while read -r old new ref; do
  if [ "$ref" != "$ORCA_CREDENTIAL_GATEWAY_ALLOWED_REF" ]; then
    echo "credential gateway: this worker may push only $ORCA_CREDENTIAL_GATEWAY_ALLOWED_REF" >&2
    exit 1
  fi
done
`

const HOOKS = 'gateway-hooks'
// The hook folder before the rename to credential gateway; removed when a mirror is hooked again.
const LEGACY_HOOKS = 'relay-hooks'

/** Whether the mirror at `mirror` runs this build's hook: the file as written here, and the path. */
export async function hooked(mirror: string, git: MirrorGit): Promise<boolean> {
  const hook = await readFile(join(mirror, HOOKS, 'pre-receive'), 'utf8').catch(() => null)
  if (hook !== PRE_RECEIVE) {
    return false
  }
  const path = await git(['-C', mirror, 'config', '--get', 'core.hooksPath'])
  return path.code === 0 && path.stdout.toString('utf8').trim() === join(mirror, HOOKS)
}

/** Settings and the pre-receive hook of the mirror that will sit at `mirror`, written in `dir`. The
 *  hook is complete before git is pointed at it, and replaced by a rename, so a running push never
 *  meets a missing or half-written hook. */
export async function hookMirror(dir: string, mirror: string, git: MirrorGit): Promise<void> {
  const hooks = join(dir, HOOKS)
  await mkdir(hooks, { recursive: true, mode: 0o700 })
  const temp = join(hooks, `.pre-receive.${process.pid}.tmp`)
  await writeFile(temp, PRE_RECEIVE, { mode: 0o700 })
  await chmod(temp, 0o700)
  await rename(temp, join(hooks, 'pre-receive'))
  for (const [key, value] of [
    ['receive.denyNonFastForwards', 'true'],
    ['receive.denyDeletes', 'true'],
    ['gc.auto', '256'],
    ['core.hooksPath', join(mirror, HOOKS)]
  ]) {
    await git(['-C', dir, 'config', key, value])
  }
  await rm(join(dir, LEGACY_HOOKS), { recursive: true, force: true })
}
