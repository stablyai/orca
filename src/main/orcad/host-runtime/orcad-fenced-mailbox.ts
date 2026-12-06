import { constants, closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { once } from 'node:events'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  createRuntimeFencedMailbox,
  registerFencedMailboxTargets
} from '../../runtime/orchestration/fenced-mailbox-runtime'

const absolutePath = z.string().refine(isAbsolute)
const configSchema = z.strictObject({
  issuer: z.string().min(1).max(512),
  subject: z.string().min(1).max(512),
  socketPath: absolutePath,
  keyPath: absolutePath,
  grantPath: absolutePath
})
const dispatchScope = z.strictObject({
  runId: z.string().min(1).max(80),
  dispatchId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
})
const grantSchema = z.strictObject({
  issuer: z.string(),
  subject: z.string(),
  expiresAt: z.number().int(),
  targets: z
    .tuple([dispatchScope, dispatchScope])
    .refine(([first, second]) => first.dispatchId !== second.dispatchId)
})

function readPrivateFile(path: string, limit: number): Buffer {
  if (!isAbsolute(path)) {
    throw new Error('Expected an absolute protected mailbox configuration path.')
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
      throw new Error('Protected mailbox configuration files must be private and service-owned.')
    }
    const bytes = Buffer.alloc(limit + 1)
    let size = 0
    while (size < bytes.length) {
      const count = readSync(fd, bytes, size, bytes.length - size, null)
      if (!count) {
        break
      }
      size += count
    }
    if (size > limit) {
      throw new Error('Protected mailbox configuration exceeds its size limit.')
    }
    return bytes.subarray(0, size)
  } finally {
    closeSync(fd)
  }
}

export async function startOrcadFencedMailbox(runtime: OrcaRuntimeService, configPath: string) {
  if (process.platform !== 'linux' || !process.getuid?.()) {
    throw new Error('The protected mailbox requires a non-root Linux service.')
  }
  const { issuer, subject, socketPath, keyPath, grantPath } = configSchema.parse(
    JSON.parse(readPrivateFile(configPath, 4096).toString('utf8'))
  )
  let running = true
  const canDelegate = (recipient: z.infer<typeof dispatchScope>) => {
    if (!running) {
      return false
    }
    try {
      const grant = grantSchema.parse(JSON.parse(readPrivateFile(grantPath, 4096).toString('utf8')))
      return (
        grant.issuer === issuer &&
        grant.subject === subject &&
        grant.expiresAt > Date.now() &&
        grant.targets.some(
          (target) => target.runId === recipient.runId && target.dispatchId === recipient.dispatchId
        )
      )
    } catch {
      return false
    }
  }
  const key = readPrivateFile(keyPath, 32)
  const mailbox = createRuntimeFencedMailbox(runtime, {
    key,
    actor: { issuer, subject },
    canDelegate
  })
  key.fill(0)
  const server = mailbox.listen(socketPath)
  await once(server, 'listening')
  server.on('error', () => {
    running = false
    console.error('[orcad] Protected mailbox socket failed; sends disabled.')
  })
  const unregister = registerFencedMailboxTargets(runtime, mailbox.publishListedTerminal)
  return async () => {
    running = false
    unregister()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  }
}
