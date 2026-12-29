import { describe, expect, it, vi } from 'vitest'
import { createAgentStatusExtensionHarness } from './agent-status-extension-test-harness'

function fileStat() {
  return { mtimeMs: 1, size: 10, ino: 1, isFile: () => true }
}

function dirStat() {
  return { mtimeMs: 1, size: 0, ino: 2, isFile: () => false }
}

function spawnedArgs(call: readonly unknown[] | undefined): string[] {
  const args = call?.[1]
  return Array.isArray(args) ? args.map(String) : []
}

describe('Pi WSL Windows curl.exe fallback', () => {
  it('finds curl.exe on PATH and maps sibling endpoint.curl through wslpath under custom automount roots', async () => {
    const curlPath = '/c/Windows/system32/curl.exe'
    const endpointDir = '/c/Users/dev/AppData/Roaming/orca/agent-hooks'
    const endpointFile = `${endpointDir}/endpoint.cmd`
    const siblingCurl = `${endpointDir}/endpoint.curl`
    const wslpathCalls: string[][] = []

    const harness = createAgentStatusExtensionHarness({
      kind: 'pi',
      env: {
        WSL_DISTRO_NAME: 'Ubuntu',
        PATH: '/usr/bin:/c/Windows/system32',
        ORCA_AGENT_HOOK_ENDPOINT: endpointFile
      },
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1')
      },
      statSync: (p) => {
        if (p === curlPath || p === endpointFile || p === siblingCurl) {
          return fileStat()
        }
        throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })
      },
      readFileSync: (p) => {
        if (p === endpointFile) {
          return 'set ORCA_AGENT_HOOK_PORT=4321\r\nset ORCA_AGENT_HOOK_TOKEN=token-1\r\n'
        }
        if (p === siblingCurl) {
          return 'header = "X-Orca-Agent-Hook-Token: token-1"\n'
        }
        throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })
      },
      execFileSync: (program, args) => {
        expect(program).toBe('wslpath')
        wslpathCalls.push([...args])
        if (args[0] === '-w' && args[1] === siblingCurl) {
          return 'C:\\Users\\dev\\AppData\\Roaming\\orca\\agent-hooks\\endpoint.curl\n'
        }
        throw new Error(`unexpected wslpath args: ${args.join(' ')}`)
      }
    })

    await harness.callHook('agent_start', {})
    await vi.waitFor(() => expect(harness.spawnMock).toHaveBeenCalledTimes(1))

    expect(harness.spawnMock.mock.calls[0]?.[0]).toBe(curlPath)
    const firstArgs = spawnedArgs(harness.spawnMock.mock.calls[0])
    const kIndex = firstArgs.indexOf('-K')
    expect(kIndex).toBeGreaterThan(-1)
    expect(firstArgs[kIndex + 1]).toBe(
      'C:\\Users\\dev\\AppData\\Roaming\\orca\\agent-hooks\\endpoint.curl'
    )
    expect(wslpathCalls).toEqual([['-w', siblingCurl]])

    // Subsequent posts reuse the cached curl.exe and endpoint.curl Windows path without re-running wslpath.
    await harness.callHook('agent_end', {})
    await vi.waitFor(() => expect(harness.spawnMock).toHaveBeenCalledTimes(2))
    expect(wslpathCalls).toEqual([['-w', siblingCurl]])
  })

  it('resolves curl.exe via wslpath -u and converts custom-root tmpdir via wslpath -w when appendWindowsPath is disabled', async () => {
    const customCurl = '/mnt/host/d/Windows/System32/curl.exe'
    const customTmp = '/mnt/host/c/Temp'
    const wslpathCalls: string[][] = []
    const writtenFiles = new Map<string, string>()
    const removedDirs: string[] = []

    const harness = createAgentStatusExtensionHarness({
      kind: 'omp',
      env: {
        WSL_DISTRO_NAME: 'docker-desktop',
        PATH: '/usr/local/bin:/usr/bin:/bin',
        SystemRoot: 'D:\\Windows\\'
      },
      tmpdir: customTmp,
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1')
      },
      statSync: (p) => {
        if (p === customCurl) {
          return fileStat()
        }
        throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })
      },
      mkdtempSync: (prefix) => `${prefix}abc123`,
      writeFileSync: (p, data) => {
        writtenFiles.set(p, data)
      },
      rmSync: (p) => {
        removedDirs.push(p)
      },
      execFileSync: (program, args) => {
        expect(program).toBe('wslpath')
        wslpathCalls.push([...args])
        if (args[0] === '-u' && args[1] === 'D:\\Windows\\System32\\curl.exe') {
          return `${customCurl}\n`
        }
        if (args[0] === '-w' && args[1] === customTmp) {
          return 'C:\\Temp\n'
        }
        throw new Error(`unexpected wslpath args: ${args.join(' ')}`)
      }
    })

    await harness.callHook('agent_start', {})
    await vi.waitFor(() => expect(harness.spawnMock).toHaveBeenCalledTimes(1))

    expect(harness.spawnMock.mock.calls[0]?.[0]).toBe(customCurl)
    const args = spawnedArgs(harness.spawnMock.mock.calls[0])
    const kIndex = args.indexOf('-K')
    expect(args[kIndex + 1]).toBe('C:\\Temp\\orca-wsl-curl-abc123\\endpoint.curl')
    expect(writtenFiles.get(`${customTmp}/orca-wsl-curl-abc123/endpoint.curl`)).toBe(
      'header = "X-Orca-Agent-Hook-Token: token-1"\n'
    )
    expect(wslpathCalls).toEqual([
      ['-u', 'D:\\Windows\\System32\\curl.exe'],
      ['-w', customTmp]
    ])
    await vi.waitFor(() => expect(removedDirs).toContain(`${customTmp}/orca-wsl-curl-abc123`))
  })

  it('skips relative, directory, and non-executable PATH entries and falls back when wslpath is absent', async () => {
    const fallbackCurl = '/mnt/c/Windows/System32/curl.exe'
    const nonExecCurl = '/opt/bad/curl.exe'
    const dirCurl = '/opt/dir/curl.exe'

    const harness = createAgentStatusExtensionHarness({
      kind: 'pi',
      env: {
        WSL_DISTRO_NAME: 'Ubuntu',
        PATH: '.:/opt/dir:/opt/bad:/usr/bin'
      },
      tmpdir: '/tmp',
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1')
      },
      statSync: (p) => {
        if (p === dirCurl) {
          return dirStat()
        }
        if (p === nonExecCurl || p === fallbackCurl || p === 'curl.exe' || p === './curl.exe') {
          return fileStat()
        }
        throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })
      },
      accessSync: (p) => {
        if (p === nonExecCurl) {
          throw Object.assign(new Error(`EACCES: ${p}`), { code: 'EACCES' })
        }
      }
    })

    await harness.callHook('agent_start', {})
    await vi.waitFor(() => expect(harness.spawnMock).toHaveBeenCalledTimes(1))

    expect(harness.spawnMock.mock.calls[0]?.[0]).toBe(fallbackCurl)
    const args = spawnedArgs(harness.spawnMock.mock.calls[0])
    const kIndex = args.indexOf('-K')
    expect(args[kIndex + 1]).toBe(
      '\\\\wsl.localhost\\Ubuntu\\tmp\\orca-wsl-curl-tmp\\endpoint.curl'
    )
  })
})
