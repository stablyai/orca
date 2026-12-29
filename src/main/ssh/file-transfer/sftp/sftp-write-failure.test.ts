import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import ssh2, { type Client, type Server, type SFTPWrapper } from 'ssh2'
import { uploadBuffer, writeStringViaSftp } from './sftp-upload'

const { STATUS_CODE } = ssh2.utils.sftp
const CONTENTS = 'x'.repeat(300_000)

let server: Server
let client: Client
let sftp: SFTPWrapper
let writesBeforeFailure: number

beforeEach(async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
  server = new ssh2.Server({ hostKeys: [privateKey] }, (connection) => {
    connection.on('authentication', (context) => context.accept())
    connection.on('session', (acceptSession) => {
      acceptSession().on('sftp', (acceptSftp) => {
        const remote = acceptSftp()
        remote.on('OPEN', (id) => remote.handle(id, Buffer.from([1])))
        remote.on('FSTAT', (id) =>
          remote.attrs(id, { mode: 0o644, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 })
        )
        remote.on('FSETSTAT', (id) => remote.status(id, STATUS_CODE.OK))
        remote.on('CLOSE', (id) => remote.status(id, STATUS_CODE.OK))
        remote.on('WRITE', (id) => {
          if (writesBeforeFailure > 0) {
            writesBeforeFailure -= 1
            remote.status(id, STATUS_CODE.OK)
          } else {
            remote.status(id, STATUS_CODE.FAILURE, 'No space left on device')
          }
        })
      })
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('The test server has no port')
  }
  client = new ssh2.Client()
  await new Promise<void>((resolve, reject) => {
    client.once('ready', resolve).once('error', reject)
    client.connect({ host: '127.0.0.1', port: address.port, username: 'user', password: 'test' })
  })
  sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
    client.sftp((error, session) => (error ? reject(error) : resolve(session)))
  })
})

afterEach(() => {
  client.end()
  server.close()
})

const writers: [string, () => Promise<void>][] = [
  ['uploadBuffer', () => uploadBuffer(sftp, Buffer.from(CONTENTS), '/remote/file')],
  [
    'uploadBuffer in append mode',
    () => uploadBuffer(sftp, Buffer.from(CONTENTS), '/remote/file', { append: true })
  ],
  ['writeStringViaSftp', () => writeStringViaSftp(sftp, '/remote/file', CONTENTS)]
]

it.each(writers)('%s rejects when the server refuses a write', async (_name, write) => {
  writesBeforeFailure = 0
  await expect(write()).rejects.toThrow('No space left on device')

  // The disk fills up after the first part of the file is stored.
  writesBeforeFailure = 1
  await expect(write()).rejects.toThrow('No space left on device')
})
