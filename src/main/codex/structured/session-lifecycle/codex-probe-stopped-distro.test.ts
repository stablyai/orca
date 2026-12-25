import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import * as distroGate from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { codexProviderProbeCwd } from './codex-provider-session-rename'

it("asks Codex from outside a chat's folder while its distro is stopped", async () => {
  const folder = tmpdir()
  const blocked = vi.spyOn(distroGate, 'blockedWslDistroForPath').mockResolvedValue(null)
  const record = agentSessionRecordFixture({ sessionId: 'chat', launchDirectory: folder })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pinned chat reads no dependency.
  const deps = {} as Parameters<typeof codexProviderProbeCwd>[1]

  await expect(codexProviderProbeCwd(record, deps, true)).resolves.toBe(folder)
  blocked.mockResolvedValue({ distro: 'Ubuntu', state: 'stopped' })
  await expect(codexProviderProbeCwd(record, deps, true)).resolves.not.toBe(folder)
  // A fork is a user action and keeps the folder it gets.
  await expect(codexProviderProbeCwd(record, deps)).resolves.toBe(folder)
})
