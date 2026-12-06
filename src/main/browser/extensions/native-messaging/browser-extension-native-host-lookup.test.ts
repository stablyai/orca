import { expect, it } from 'vitest'
import { resolveNativeMessagingHost } from './browser-extension-native-host-lookup'

const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'

it('finds a host whose manifest starts with a UTF-8 BOM, like Chrome', async () => {
  const manifest = JSON.stringify({
    name: 'com.example.host',
    description: 'Example host',
    type: 'stdio',
    path: '/opt/example/host',
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`]
  })
  const result = await resolveNativeMessagingHost('com.example.host', EXTENSION_ID, {
    platform: 'linux',
    sources: [{ kind: 'folder', folder: '/etc/opt/chrome/native-messaging-hosts' }],
    readFile: async () => `\uFEFF${manifest}`,
    isFile: async () => true,
    readRegistryDefault: () => null
  })
  expect(result).toEqual({
    ok: true,
    program: '/opt/example/host',
    manifestPath: '/etc/opt/chrome/native-messaging-hosts/com.example.host.json'
  })
})
