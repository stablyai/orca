import { Readable } from 'node:stream'
import { expect, it } from 'vitest'
import { readApiKeyFromStdin } from './stdin-api-key'

it('reads a key piped from a file Windows PowerShell saved as UTF-16', async () => {
  const stdin = Readable.from([Buffer.from('\uFEFFdemo_key_1234\r\n', 'utf16le')])

  await expect(
    readApiKeyFromStdin({ name: 'an API key', pipeExample: 'cat key.txt |', maxLength: 512 }, stdin)
  ).resolves.toBe('demo_key_1234')
})
