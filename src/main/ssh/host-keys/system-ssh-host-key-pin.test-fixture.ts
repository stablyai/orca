import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadSsh2 } from '../authentication/ssh2-module-load'
import { createOpenSshPrivateKeyFixture } from '../authentication/testing/ssh-security-key-identity.test-fixture'

export type TestKey = 'server-key' | 'other-key'

/** Loopback-only SSH server with generated keys and no real command execution. */
export async function startPinTestServer(
  dir: string,
  options: { fidoFallback?: boolean; cancelPassword?: boolean; rejectLogin?: boolean },
  cleanups: (() => void)[]
) {
  const ssh2 = loadSsh2()
  const keys = {
    'server-key': ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }),
    'other-key': ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 })
  }
  const publicKey = (key: TestKey): string => keys[key].public.split(' ')[1]!
  writeFileSync(
    join(dir, 'client-key'),
    ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).private,
    {
      mode: 0o600
    }
  )
  const postQuantumKey = join(dir, 'pq-key')
  writeFileSync(postQuantumKey, createOpenSshPrivateKeyFixture(['ssh-mldsa44-ed25519']), {
    mode: 0o600
  })

  const fidoKey = join(dir, 'fallback-key')
  if (options.fidoFallback) {
    writeFileSync(fidoKey, createOpenSshPrivateKeyFixture(['sk-ssh-ed25519@openssh.com']), {
      mode: 0o600
    })
  }
  const observed = { forwarded: false, logins: 0 }
  const server = new ssh2.Server({ hostKeys: [keys['server-key'].private] }, (client) => {
    client.on('error', () => {})
    client.on('authentication', (ctx) => {
      if (options.cancelPassword) {
        ctx.reject(['password'])
      } else if (ctx.method === 'publickey' && !options.rejectLogin) {
        ctx.accept()
      } else {
        ctx.reject(['publickey'])
      }
    })
    client.on('ready', () => observed.logins++)
    client.on('session', (accept) => {
      const session = accept()
      session.on('auth-agent', (allow) => {
        observed.forwarded = true
        allow?.()
      })
      session.on('exec', (acceptExec, _reject, info) => {
        const stream = acceptExec()
        if (info.command.includes('hold-channel')) {
          stream.once('data', (message: Buffer) => {
            stream.write(message)
            stream.exit(0)
            stream.end()
          })
          stream.write('ready')
          return
        }
        stream.write('ORCA-SYSTEM-SSH-OK\n')
        stream.exit(0)
        stream.end()
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  cleanups.push(() => server.close())
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP address')
  }
  const { port } = address

  return { port, publicKey, postQuantumKey, fidoKey, observed }
}
