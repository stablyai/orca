import { randomUUID } from 'node:crypto'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  authorityProfile,
  openAuthorityRuntime,
  root
} from '../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { makeTestBot } from './bot.test-fixture'
import { prepareStructuredAgentSessionCreateForWorktree } from '../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create'
import { CREATE_TEST_CALLER } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-create.test-fixture'

afterEach(() => vi.unstubAllEnvs())

it('pins Hermes on either public selector for the same bot folder', async () => {
  const home = join(root, 'hermes-home')
  const named = join(home, 'profiles', 'builder')
  const windows = process.platform === 'win32'
  const cli = join(home, windows ? 'hermes.cmd' : 'hermes')
  await mkdir(named, { recursive: true })
  await writeFile(join(named, 'config.yaml'), '')
  await writeFile(
    cli,
    windows
      ? '@echo off\r\necho Hermes Agent v0.23.6\r\n'
      : '#!/bin/sh\necho "Hermes Agent v0.23.6"\n'
  )
  if (!windows) {
    await chmod(cli, 0o700)
  }
  vi.stubEnv('HERMES_HOME', home)
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  const data = await authorityProfile([])
  const bot = makeTestBot({
    agent: 'hermes',
    folderWorkspaceId: data.folderId,
    hermesProfile: 'builder'
  })
  data.profile.saveBot(bot)
  data.profile.updateSettings({
    agentCmdOverrides: { hermes: cli },
    nativeChatSessionOptions: { hermes: { model: 'host-model' } }
  })
  const { runtime, host } = await openAuthorityRuntime(data)
  for (const worktree of [`id:folder:${data.folderId}`, `folder:${data.folderId}`]) {
    const fresh = await prepareStructuredAgentSessionCreateForWorktree({
      runtime,
      ensureHost: async () => host,
      caller: CREATE_TEST_CALLER,
      worktree,
      agent: 'hermes',
      atRest: true,
      envelope: {
        sessionId: randomUUID(),
        clientOperationId: randomUUID(),
        expectedRuntimeFence: null,
        payloadFingerprint: 'fixture'
      }
    })
    expect(fresh.attachParams.accountHome).toEqual({
      variable: 'HERMES_HOME',
      path: named,
      hermesProfile: 'builder'
    })
    expect(fresh.attachParams.options?.model).toBeUndefined()
  }
})
