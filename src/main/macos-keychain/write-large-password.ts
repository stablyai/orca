import { runProcess } from '@orca/process-host'

// security -i caps each line at 4096 bytes. Keep the bytes on stdin and trust security for new items.
const WRITE_PASSWORD = `
ObjC.import('Security')
const ns = value => ObjC.castRefToObject(value)
function run([service, account, length]) {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const bytes = Number(data.length)
  if (!bytes || bytes !== Number(length)) throw Error('Incomplete password')
  const item = $.NSMutableDictionary.alloc.init
  item.setObjectForKey(ns($.kSecClassGenericPassword), ns($.kSecClass))
  item.setObjectForKey($(service), ns($.kSecAttrService))
  item.setObjectForKey($(account), ns($.kSecAttrAccount))
  const changes = $.NSDictionary.dictionaryWithObjectForKey(data, ns($.kSecValueData))
  const status = Number($.SecItemUpdate(item, changes))
  if (status !== -25300) return status
  const app = Ref(), access = Ref()
  if (Number($.SecTrustedApplicationCreateFromPath('/usr/bin/security', app)) !== 0 ||
      Number($.SecAccessCreate($(service), $.NSArray.arrayWithObject(ns(app[0])), access)) !== 0) {
    throw Error('Cannot set Keychain access')
  }
  item.setObjectForKey(ns(access[0]), ns($.kSecAttrAccess))
  item.setObjectForKey(data, ns($.kSecValueData))
  return $.SecItemAdd(item, null)
}
`

export async function writeLargeKeychainPassword(
  service: string,
  account: string,
  password: string,
  timeoutMs: number
): Promise<void> {
  const result = await runProcess({
    program: '/usr/bin/osascript',
    args: [
      '-l',
      'JavaScript',
      '-e',
      WRITE_PASSWORD,
      '--',
      service,
      account,
      String(Buffer.byteLength(password))
    ],
    input: password,
    timeoutMs
  })
  if (result.code !== 0 || result.timedOut || result.stdout.trim() !== '0') {
    throw new Error('Could not write the macOS Keychain item.')
  }
}
