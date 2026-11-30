import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { listEphemeralVmRuntimes } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import {
  beginEphemeralVmProvisioning,
  endEphemeralVmProvisioning
} from './runtime-provisioning-persistence'

it('records lifecycle commands for recipes declaring Git access', () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-vm-git-access-'))
  const args = {
    userDataPath,
    repoPath: userDataPath,
    recipe: {
      id: 'local-checkout',
      name: 'Local checkout',
      create: './create.sh',
      destroy: './destroy.sh',
      gitAccess: 'none' as const
    }
  }
  try {
    const writeAhead = beginEphemeralVmProvisioning(args)
    try {
      const record = listEphemeralVmRuntimes(userDataPath).find(
        (runtime) => runtime.id === writeAhead.instanceId
      )
      expect(record?.recipe).toEqual({
        id: 'local-checkout',
        name: 'Local checkout',
        create: './create.sh',
        destroy: './destroy.sh'
      })
    } finally {
      endEphemeralVmProvisioning(args, writeAhead)
    }
  } finally {
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
