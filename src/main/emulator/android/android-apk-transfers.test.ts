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
