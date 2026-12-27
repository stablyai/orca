import { runProcess } from '@orca/process-host'
import { canonicalEmail } from '../../shared/imessage-address'
import type { IMessageAccess } from '../../shared/connector-imessage-contract'

// Ask TCC without sending an event or launching Messages during passive refreshes.
const PREFLIGHT = `ObjC.import('Cocoa')
ObjC.import('CoreServices')
ObjC.bindFunction('AEDeterminePermissionToAutomateTarget',['int',['void *','unsigned int','unsigned int','bool']])
const app = $.NSAppleEventDescriptor.descriptorWithBundleIdentifier('com.apple.MobileSMS')
const permission = $.AEDeterminePermissionToAutomateTarget(app.aeDesc,0x2a2a2a2a,0x2a2a2a2a,false)
let aliases
try {
  const prefs = $.NSUserDefaults.standardUserDefaults.persistentDomainForName('com.apple.madrid')
  aliases = ObjC.deepUnwrap(prefs.objectForKey('IMD-IDS-Aliases'))
} catch {}
JSON.stringify({permission, aliases})`

const ACCOUNTS = `use framework "Foundation"
use scripting additions
set accountsList to current application's NSMutableArray's array()
tell application "Messages"
  repeat with acc in (every account whose service type is iMessage and enabled is true)
    if connection status of acc is connected then
      set accountId to (id of acc) as text
      set accountName to (description of acc) as text
      accountsList's addObject:{accountId, accountName}
    end if
  end repeat
end tell
set payload to current application's NSJSONSerialization's dataWithJSONObject:accountsList options:0 |error|:(missing value)
return (current application's NSString's alloc()'s initWithData:payload encoding:4) as text`

export type Account = { id: string; address: string }

export function verifiedAccounts(data: unknown): Account[] {
  if (!Array.isArray(data)) {
    return []
  }
  const accounts: Account[] = []
  for (const row of data) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0]) {
      return []
    }
    const addresses = new Set(row.map(canonicalEmail).filter((email) => email !== null))
    if (addresses.size !== 1) {
      return []
    }
    accounts.push({ id: row[0], address: [...addresses][0] })
  }
  return new Set(accounts.map((a) => a.address)).size === accounts.length ? accounts : []
}

function parseOutput(output: string): unknown {
  try {
    return JSON.parse(output)
  } catch {
    throw new Error('IMESSAGE_CHECK_FAILED')
  }
}

export async function messagesAccounts(allow: boolean): Promise<{
  automation: IMessageAccess['automation']
  accounts: Account[]
  unverified?: boolean
  aliases?: unknown
}> {
  const run = (args: string[]) =>
    runProcess({
      program: '/usr/bin/osascript',
      args,
      timeoutMs: allow ? 60000 : 6000,
      maxOutputBytes: 8192
    })
  const probe = await run(['-l', 'JavaScript', '-e', PREFLIGHT])
  if (probe.code !== 0 || probe.timedOut) {
    throw new Error('IMESSAGE_CHECK_FAILED')
  }
  const data = parseOutput(probe.stdout)
  if (
    !data ||
    typeof data !== 'object' ||
    !('permission' in data) ||
    typeof data.permission !== 'number'
  ) {
    throw new Error('IMESSAGE_CHECK_FAILED')
  }
  const permission = data.permission
  const aliases = 'aliases' in data ? data.aliases : undefined
  if (!allow && permission !== 0) {
    if (permission === -600) {
      return { automation: 'closed', accounts: [], aliases }
    }
    if (permission !== -1743 && permission !== -1744) {
      throw new Error('IMESSAGE_CHECK_FAILED')
    }
    return { automation: permission === -1743 ? 'denied' : 'ask', accounts: [] }
  }
  const result = await run(['-e', ACCOUNTS])
  if (result.code !== 0 || result.timedOut) {
    if (result.stderr.includes('(-600)')) {
      return { automation: 'closed', accounts: [], aliases }
    }
    if (result.stderr.includes('-1743')) {
      return { automation: 'denied', accounts: [] }
    }
    throw new Error('IMESSAGE_CHECK_FAILED')
  }
  const rows = parseOutput(result.stdout)
  if (!Array.isArray(rows)) {
    throw new Error('IMESSAGE_CHECK_FAILED')
  }
  const accounts = verifiedAccounts(rows)
  const unverified = !accounts.length && rows.length > 0
  return {
    automation: 'allowed',
    accounts,
    unverified,
    aliases: accounts.length === 1 ? aliases : null
  }
}

export async function openMessages(recipient?: string) {
  const result = await runProcess({
    program: '/usr/bin/open',
    args: [
      '-b',
      'com.apple.MobileSMS',
      ...(recipient ? [`sms:${encodeURIComponent(recipient)}`] : [])
    ],
    timeoutMs: 5000,
    maxOutputBytes: 4096
  })
  if (result.code !== 0 || result.timedOut) {
    throw new Error('IMESSAGE_OPEN_FAILED')
  }
}
