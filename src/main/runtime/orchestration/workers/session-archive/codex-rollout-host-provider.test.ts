import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { copyCodexRolloutForThisHost } from './codex-rollout-host-provider'

let dir = ''

afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('drops the provider a moved Codex rollout was made under and keeps every other byte', async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-codex-rollout-'))
  const source = join(dir, 'source.jsonl')
  const target = join(dir, 'target.jsonl')
  const rest =
    '{"type":"response_item","payload":{"model_provider":"ci-pool"}}\n{"type":"event_msg"}\n'
  writeFileSync(
    source,
    `{"type":"session_meta","payload":{"id":"t-1","cwd":"/work/build-box-1","model_provider":"orca-credential-gateway"}}\n${rest}`
  )

  await copyCodexRolloutForThisHost(source, target)

  expect(readFileSync(target, 'utf8')).toBe(
    `{"type":"session_meta","payload":{"id":"t-1","cwd":"/work/build-box-1"}}\n${rest}`
  )
})
