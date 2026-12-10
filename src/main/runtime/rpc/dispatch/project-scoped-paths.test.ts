import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RpcContext, RpcMethod } from '../core'
import { isWithinConfinedCheckout } from '../../files/project-checkout-confinement'
import { confinedWrite } from './project-scoped-paths'

let root: string

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub handlers and the confinement wrapper never read the context.
const ctx = {} as RpcContext

function stubMethod(name: string, handler: () => void): RpcMethod {
  return { name, permission: 'workspace', share: 'not-shared', params: null, handler }
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-scoped-paths-')))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function scopedDelete(relativePath: string): { method: RpcMethod; ran: () => boolean } {
  let ran = false
  const method = confinedWrite(
    stubMethod('files.delete', () => {
      ran = true
    }),
    { single: new Map([['relativePath', { realRoot: root, relativePath }]]) }
  )!
  return { method, ran: () => ran }
}

describe('confinedWrite', () => {
  it('refuses to delete a directory holding a Git directory or host-run name below it', async () => {
    await mkdir(join(root, 'nested', 'deep', '.git'), { recursive: true })
    await writeFile(join(root, 'nested', 'deep', '.git', 'config'), '')
    await mkdir(join(root, 'hooks', '.orca'), { recursive: true })
    await mkdir(join(root, 'plain', 'sub'), { recursive: true })

    for (const path of ['nested', 'hooks']) {
      const { method, ran } = scopedDelete(path)
      await expect(method.handler({}, ctx)).rejects.toThrow()
      expect(ran()).toBe(false)
    }
    const plain = scopedDelete('plain')
    await plain.method.handler({}, ctx)
    expect(plain.ran()).toBe(true)
  })

  it('refuses an authorized real path that resolves into a Git directory', async () => {
    let seen: boolean[] = []
    const method = confinedWrite(
      stubMethod('files.write', () => {
        seen = [
          isWithinConfinedCheckout(join(root, 'safe', 'config')),
          isWithinConfinedCheckout(join(root, '.git', 'config')),
          isWithinConfinedCheckout(join(root, 'sub', '.orca', 'hook'))
        ]
      }),
      { single: new Map([['relativePath', { realRoot: root, relativePath: 'safe/config' }]]) }
    )!
    await method.handler({}, ctx)
    expect(seen).toEqual([true, false, false])
  })
})
