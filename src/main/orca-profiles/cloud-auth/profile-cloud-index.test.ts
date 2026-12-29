import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { createCloudLinkedOrcaProfileRecord } from './profile-cloud-index'

const testState = { dir: '' }
const cloud = {
  userId: 'u1',
  cloudProfileId: 'c1',
  email: 'user@example.test',
  linkedAt: 1
}

installFakeAppEnvironment({ getPath: () => testState.dir })

describe('profile-cloud-index', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-cloud-profile-test-'))
    installFakeAppEnvironment({ getPath: () => testState.dir })
  })

  afterEach(() => {
    removeTreeSync(testState.dir)
  })

  it.each([
    ['中文配置', '中'],
    ['élan', 'É'],
    ['𠮷野家', '𠮷'],
    ['work', 'W'],
    ['---', 'C']
  ])('derives avatar initial for %s as %s', async (name, expectedInitial) => {
    const created = await createCloudLinkedOrcaProfileRecord(
      cloud,
      { name },
      testState.dir,
      () => {}
    )

    expect(created.profile.avatar.initials).toBe(expectedInitial)
  })
})
