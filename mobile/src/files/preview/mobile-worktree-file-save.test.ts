import { describe, expect, it } from 'vitest'
import { Buffer } from 'node:buffer'
import { getWrittenContentDiskSignature } from '../../../../src/shared/file-write/disk-baseline-signature'
import { STAGED_FILE_SAVE_METHODS } from '../../../../src/shared/file-write/staged-file-save'
import {
  FileSaveChunk,
  FileSaveCommit
} from '../../../../src/shared/rpc-contract/filesystem/files-staged-save-params'
import {
  createFakeBridgePortPair,
  disposeBridgePortPair
} from '../../mobile-web-shell/bridge/test-support/bridge-port-pair-test-harness'
import { rpcSuccess } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { saveMobileWorktreeFile } from './mobile-worktree-file-save'

const source = { source: 'worktree', worktreeId: 'fixture', relativePath: 'report.csv' } as const
const original = '"a","b","c"\r\n'.repeat(35_000)
const edited = original.replace('"a"', '"雨"')

describe('saving a workspace file through the mobile bridge', () => {
  it.each([false, true])(
    'uses the guarded write for a shortened draft (staged capability: %s)',
    async (supportsStagedSave) => {
      const pair = createFakeBridgePortPair()
      try {
        await pair.flush()
        if (!supportsStagedSave) {
          await expect(
            saveMobileWorktreeFile(pair.client, source, edited, original)
          ).rejects.toMatchObject({ code: 'bridge_request_oversized' })
          await pair.flush()
          expect(pair.rpc.requests).toHaveLength(0)
        }

        const outcome = saveMobileWorktreeFile(pair.client, source, '"雨"\r\n', original, {
          supportsStagedSave
        })
        await pair.flush()
        expect(pair.rpc.requests).toHaveLength(1)
        const [request] = pair.rpc.requests
        expect(request.method).toBe('files.writeIfUnchanged')
        expect(request.args[1]).toMatchObject({
          content: '"雨"\r\n',
          diskPrecondition: {
            expectedSignature: getWrittenContentDiskSignature(original),
            requireLosslessUtf8: true
          }
        })
        request.resolve(rpcSuccess('save', { ok: true }))
        await pair.flush()
        await expect(outcome).resolves.toEqual({ status: 'saved' })
      } finally {
        await disposeBridgePortPair(pair)
      }
    }
  )

  it.each(['original', 'changed'] as const)(
    'commits the original edit bytes with a disk precondition when disk is %s',
    async (diskVersion) => {
      const pair = createFakeBridgePortPair()
      let disk = diskVersion === 'original' ? original : 'A newer desktop version'
      const chunks: Buffer[] = []
      let offset = 0
      const saveId = 'a158ea3e-9893-4eaf-85fe-64d762d97567'
      try {
        await pair.flush()
        const outcome = saveMobileWorktreeFile(pair.client, source, edited, original, {
          supportsStagedSave: true
        })
        // Baseline fails before posting a request, so the expectation on begin also fails without the fix.
        void outcome.catch(() => {})
        await pair.flush()
        const begin = pair.rpc.requests.at(-1)
        expect(begin?.method).toBe(STAGED_FILE_SAVE_METHODS.begin)
        expect(begin?.args[1]).toEqual({
          worktree: 'id:fixture',
          relativePath: 'report.csv',
          expectedExecutionHostId: 'local',
          totalBytes: Buffer.byteLength(edited)
        })
        begin?.resolve(rpcSuccess('begin', { saveId }))

        for (let index = 0; index < 2; index += 1) {
          await pair.flush()
          const chunk = pair.rpc.requests.at(-1)
          expect(chunk?.method).toBe(STAGED_FILE_SAVE_METHODS.chunk)
          const params = FileSaveChunk.parse(chunk?.args[1])
          expect(params.saveId).toBe(saveId)
          expect(params.offset).toBe(offset)
          const bytes = Buffer.from(params.contentBase64, 'base64')
          chunks.push(bytes)
          offset += bytes.length
          chunk?.resolve(rpcSuccess('chunk', { ok: true }))
        }

        await pair.flush()
        const commit = pair.rpc.requests.at(-1)
        expect(commit?.method).toBe(STAGED_FILE_SAVE_METHODS.commit)
        const params = FileSaveCommit.parse(commit?.args[1])
        expect(params).toEqual({
          saveId,
          diskPrecondition: {
            expectedSignature: getWrittenContentDiskSignature(original),
            requireLosslessUtf8: true
          }
        })
        expect(Buffer.concat(chunks).toString('utf8')).toBe(edited)
        if (params.diskPrecondition?.expectedSignature === getWrittenContentDiskSignature(disk)) {
          disk = Buffer.concat(chunks).toString('utf8')
          commit?.resolve(rpcSuccess('commit', { ok: true }))
        } else {
          commit?.resolve(rpcSuccess('commit', { ok: false, diskConflict: 'changed' }))
        }
        await pair.flush()
        if (diskVersion === 'original') {
          expect(await outcome).toEqual({ status: 'saved' })
          expect(disk).toBe(edited)
        } else {
          expect(await outcome).toEqual({ status: 'conflict', conflict: 'changed' })
          expect(disk).toBe('A newer desktop version')
        }
      } finally {
        await disposeBridgePortPair(pair)
      }
    }
  )
})
