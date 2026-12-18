import { mkdir, realpath, rename, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { resolveAgentSessionLaunchDirectory } from '../../../../runtime/agent-session/launch/agent-session-launch-directory'
import { AgentSessionPreSpawnError } from '../../providers/structured-agent-session-adapter-errors'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createRestTestRig,
  REST_TEST_CALLER
} from './structured-agent-session-rest-test-rig.test-fixture'

it('rejects changing a canonical launch folder on retry or redirecting it on resume', async () => {
  const rig = await createRestTestRig()
  onTestFinished(() => rig.dispose())
  const root = join(await realpath(rig.root), 'project')
  await mkdir(root)
  const params = hostTestAttachParams(
    null,
    { providerHandle: undefined, launchDirectoryIsCanonical: true },
    root
  )
  const result = await rig.host.attach(REST_TEST_CALLER, params, { hostLaunchDirectory: root })
  expect(result).toMatchObject({ ok: true })
  const other = join(await realpath(rig.root), 'other')
  await mkdir(other)
  const retry = hostTestAttachParams(null, params, other)
  expect(
    await rig.host.attach(REST_TEST_CALLER, retry, { hostLaunchDirectory: other })
  ).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_conflict' }
  })
  await rig.restart()
  const saved = rig.store.requireWritableRecord(HOST_TEST_SESSION)
  const resume = () =>
    resolveAgentSessionLaunchDirectory(
      { store: rig.store, resolveWorkspacePath: async () => root },
      saved
    )
  await expect(resume()).resolves.toBe(root)
  await rename(root, `${root}-old`)
  await mkdir(`${root}-new`)
  await symlink(`${root}-new`, root, 'junction')
  await expect(resume()).rejects.toMatchObject({ reason: 'launchFolderMissing' })
})

it('only recreates a failed chat in its original launch folder', async () => {
  const rig = await createRestTestRig()
  onTestFinished(() => rig.dispose())
  const launch = (folder?: string) =>
    rig.host.attach(REST_TEST_CALLER, hostTestAttachParams(null, { providerHandle: undefined }), {
      hostLaunchDirectory: folder ? join(rig.root, folder) : undefined
    })
  rig.adapter.acquire.mockRejectedValueOnce(
    new AgentSessionPreSpawnError('missing CLI', { reason: 'cliMissing' })
  )
  expect(await launch('api')).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid' }
  })
  const failed = rig.store.getRecord(HOST_TEST_SESSION)
  expect(failed?.launchDirectory).toBe(join(rig.root, 'api'))

  for (const folder of ['web', undefined]) {
    expect(await launch(folder)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_conflict' }
    })
  }
  expect(rig.store.getRecord(HOST_TEST_SESSION)).toEqual(failed)
  expect(await launch('api')).toMatchObject({ ok: true })
})
