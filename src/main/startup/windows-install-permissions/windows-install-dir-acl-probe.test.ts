import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { CrashReportBreadcrumbData } from '#shared/crash-reporting/crash-reporting'

type AclState = {
  calls: string[]
  entries: Map<
    string,
    {
      protected: boolean
      aces: { type: number; flags: number; mask: number; sid: string | null }[]
    }
  >
}

const aclState = vi.hoisted((): AclState => ({
  calls: [],
  entries: new Map()
}))

vi.mock('#shared/secure-storage/windows-security-addon', () => ({
  loadWindowsSecurity: () => ({
    addon: {
      getDaclAces: (target: string) => {
        aclState.calls.push(target)
        return aclState.entries.get(target) ?? null
      }
    }
  })
}))

import { probeWindowsInstallDirAcl } from './windows-install-dir-acl-probe'

const installDir = 'C:\\Program Files\\Orca'
const packageGrant = {
  type: 0,
  flags: 0,
  mask: 0x1200a9,
  sid: 'S-1-15-2-2'
}
const orphanGrant = {
  type: 0,
  flags: 0,
  mask: 0x1200a9,
  sid: 'S-1-15-2-999-999'
}

function dacl(...aces: (typeof packageGrant)[]) {
  return { protected: true, aces }
}

describe('probeWindowsInstallDirAcl', () => {
  it('checks every existing shipped module for a poisoned package ACL', async () => {
    const cleanDacl = dacl(packageGrant)
    aclState.calls = []
    aclState.entries = new Map([
      [installDir, cleanDacl],
      [join(installDir, 'ffmpeg.dll'), cleanDacl],
      [join(installDir, 'libGLESv2.dll'), dacl(orphanGrant)]
    ])

    const data = await new Promise<CrashReportBreadcrumbData>((resolve) => {
      probeWindowsInstallDirAcl({
        platform: 'win32',
        installDir,
        fileExists: (target) => aclState.entries.has(target),
        recordBreadcrumb: (_name, breadcrumb) => {
          if (breadcrumb) {
            resolve(breadcrumb)
          }
        }
      })
    })

    expect(aclState.calls).toEqual([
      installDir,
      join(installDir, 'ffmpeg.dll'),
      join(installDir, 'libGLESv2.dll')
    ])
    expect(data.matchesPoisonSignature).toBe(true)
  })
})
