import { isUtf8 } from 'node:buffer'
import { runProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { boundWindowsPathEnv } from '../../shared/shell/launch/windows-path-budget'
import { loadWindowsNativeRegistry } from './windows-native-registry'
import { textDecoderForOemCodePage } from './windows-shell-output-decoding'

const OEM_CODE_PAGE_KEY = 'SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage'
const OEM_CODE_PAGE_QUERY_TIMEOUT_MS = 1_000

let oemCodePage: Promise<string | null> | undefined

async function queryOemCodePage(): Promise<string | null> {
  try {
    const registry = loadWindowsNativeRegistry()
    const page = registry.getRegistryKey(registry.HK.LM, OEM_CODE_PAGE_KEY)?.OEMCP?.value
    return typeof page === 'string' ? page : null
  } catch {
    // No registry addon (server slots, the relay): reg.exe names the page in ASCII.
  }
  const env: NodeJS.ProcessEnv = { ...process.env }
  boundWindowsPathEnv(env, { platform: 'win32' })
  const result = await runProcess({
    program: windowsSystem32Binary('reg.exe'),
    args: ['query', `HKLM\\${OEM_CODE_PAGE_KEY}`, '/v', 'OEMCP'],
    env,
    timeoutMs: OEM_CODE_PAGE_QUERY_TIMEOUT_MS
  })
  const page =
    result.code === 0 ? /^\s*OEMCP\s+REG_SZ\s+(\d+)\s*$/im.exec(result.stdout)?.[1] : null
  if (!page) {
    throw new Error('reg.exe did not name the OEM code page')
  }
  return page
}

/** The OEM code page; a failed or timed-out lookup is not cached, so the next decode asks again. */
function readOemCodePage(): Promise<string | null> {
  oemCodePage ??= queryOemCodePage().catch(() => {
    oemCodePage = undefined
    return null
  })
  return oemCodePage
}

/**
 * reg.exe writes in its console's output code page: the OEM page normally, UTF-8 under `chcp 65001`
 * (inherited by a server started from such a console). Valid non-ASCII UTF-8 is read as UTF-8, so a
 * name in an OEM page whose bytes also happen to be valid UTF-8 is misread; callers that can read
 * the registry through the native addon should take names from there.
 */
export async function decodeRegExeOutput(bytes: Buffer): Promise<string> {
  if (process.platform !== 'win32' || isUtf8(bytes)) {
    return bytes.toString('utf8')
  }
  const decoder = textDecoderForOemCodePage(await readOemCodePage())
  return decoder ? decoder.decode(bytes) : bytes.toString('utf8')
}

export function resetRegExeOutputDecodingForTests(): void {
  oemCodePage = undefined
}
