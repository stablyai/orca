import { access, readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { AndroidApkTransfers } from './android-apk-transfers'

it('only installs a complete upload from its owner and removes the staged file', async () => {
  const uploads = new AndroidApkTransfers()
  let staged = ''
  const install = vi.fn(async (path: string) => {
    staged = path
    expect(await readFile(path, 'utf8')).toBe('abc')
  })
  const send = (part: Parameters<typeof uploads.accept>[3], owner = 'desktop') =>
    uploads.accept('device', owner, 'transfer', part, install)
  await send({ action: 'start', size: 3 })
  await expect(send({ action: 'cancel' }, 'other')).rejects.toThrow()
  await expect(send({ action: 'start', size: 1 }, 'other')).rejects.toThrow()
  await send({ action: 'write', offset: 0, data: 'YQ==' })
  await expect(send({ action: 'install' })).rejects.toThrow('incomplete')
  expect(install).not.toHaveBeenCalled()
  await send({ action: 'start', size: 3 })
  await send({ action: 'write', offset: 0, data: 'YQ==' })
  await send({ action: 'write', offset: 1, data: 'YmM=' })
  await send({ action: 'install' })
  expect(install).toHaveBeenCalledOnce()
  await expect(access(staged)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects a replayed chunk and discards the partial transfer', async () => {
  const uploads = new AndroidApkTransfers()
  const install = vi.fn()
  const send = (part: Parameters<typeof uploads.accept>[3]) =>
    uploads.accept('phone', 'viewer', 'upload', part, install)
  await send({ action: 'start', size: 2 })
  const chunk = { action: 'write', offset: 0, data: 'YQ==' } as const
  await send(chunk)
  await expect(send(chunk)).rejects.toThrow('interrupted')
  await expect(send({ action: 'install' })).rejects.toThrow('expired')
  expect(install).not.toHaveBeenCalled()
})

it('discards both overlapping writes before either can become an installable APK', async () => {
  const uploads = new AndroidApkTransfers()
  const send = (part: Parameters<typeof uploads.accept>[3]) =>
    uploads.accept('phone', 'viewer', 'upload', part, async () => {})
  await send({ action: 'start', size: 1 })
  const chunk = { action: 'write', offset: 0, data: 'YQ==' } as const
  const writes = await Promise.allSettled([send(chunk), send(chunk)])
  expect(writes.map((result) => result.status)).toEqual(['rejected', 'rejected'])
  await expect(send({ action: 'install' })).rejects.toThrow('expired')
})

it('drains an owner-side install on cancel even when the publisher lost its request', async () => {
  const uploads = new AndroidApkTransfers()
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const order: string[] = []
  const install = async () => {
    started.resolve()
    await finish.promise
    order.push('installed')
  }
  const send = (part: Parameters<typeof uploads.accept>[3]) =>
    uploads.accept('phone', 'publisher', 'transfer', part, install)
  await send({ action: 'start', size: 1 })
  await send({ action: 'write', offset: 0, data: 'YQ==' })
  const receipt = send({ action: 'install' })
  await started.promise
  const stop = send({ action: 'cancel' }).then(() => order.push('stopped'))
  await expect(send({ action: 'start', size: 1 })).rejects.toThrow('in progress')
  finish.resolve()
  await Promise.all([receipt, stop])
  expect(order).toEqual(['installed', 'stopped'])
})
