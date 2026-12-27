import { execFile } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import { hasSufficientWindowsFirewallRemoteScope } from './windows-firewall-remote-scope'
import { inspectWindowsMobileFirewall } from './windows-mobile-firewall'

function runPowerShellScript(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      windowsPowerShellPath(),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', timeout: 15_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`${error.message}\n${stderr}`))
          return
        }
        resolve(stdout)
      }
    )
  })
}

type MockFirewallRule = {
  enabled: boolean
  direction: number
  profiles: number
  action: number
  protocol: number
  localPorts?: string | null
  remoteAddresses?: string | null
  applicationName?: string | null
}

type MockRsopRule = {
  enabled: 'True' | 'False'
  direction: 'Inbound' | 'Outbound'
  profile: string
  action: 'Allow' | 'Block'
  protocol: string
  localPort: string | string[]
  remoteAddress: string | string[]
}

type MockRsopProfile = {
  enabled?: 'True' | 'False' | 'NotConfigured'
  allowInboundRules?: 'True' | 'False' | 'NotConfigured'
  allowLocalFirewallRules?: 'True' | 'False' | 'NotConfigured'
}

function buildComMockPreamble(options: {
  rules: MockFirewallRule[]
  privateEnabled?: boolean
  blockAllInbound?: boolean
  localPolicyModifyState?: number
  comError?: string
  rsopProfile?: MockRsopProfile | null
  rsopRules?: MockRsopRule[]
  rsopError?: boolean
  localAddress?: string
  localPrefixLength?: number
  networkCategory?: string
  denyNetSecurity?: boolean
}): string {
  const {
    rules,
    privateEnabled = true,
    blockAllInbound = false,
    localPolicyModifyState = 0,
    comError,
    rsopProfile = null,
    rsopRules = [],
    rsopError = false,
    localAddress,
    localPrefixLength = 24,
    networkCategory = 'Private',
    denyNetSecurity = true
  } = options

  const rulesJsonBase64 = Buffer.from(JSON.stringify(rules), 'utf8').toString('base64')
  const rsopRulesJsonBase64 = Buffer.from(JSON.stringify(rsopRules), 'utf8').toString('base64')
  const rsopProfileJsonBase64 = rsopProfile
    ? Buffer.from(JSON.stringify(rsopProfile), 'utf8').toString('base64')
    : null

  const netSecurityStub = denyNetSecurity
    ? `
function Get-NetFirewallProfile {
  [CmdletBinding()]
  param($PolicyStore, $Name)
  if ($PolicyStore -eq 'RSOP') {
    ${
      rsopError
        ? `Write-Error -Message 'Access is denied.' -Category PermissionDenied -ErrorId 'Windows System Error 5,Get-NetFirewallProfile'; return`
        : rsopProfileJsonBase64
          ? `$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${rsopProfileJsonBase64}')) | ConvertFrom-Json
             return [pscustomobject]@{
               Enabled = if ($p.enabled) { $p.enabled } else { 'NotConfigured' }
               AllowInboundRules = if ($p.allowInboundRules) { $p.allowInboundRules } else { 'NotConfigured' }
               AllowLocalFirewallRules = if ($p.allowLocalFirewallRules) { $p.allowLocalFirewallRules } else { 'NotConfigured' }
             }`
          : `Write-Error -Message 'No MSFT_NetFirewallProfile objects found.' -Category ObjectNotFound -ErrorId 'CmdletizationQuery_NotFound_Name,Get-NetFirewallProfile'; return`
    }
  }
  return [pscustomobject]@{ Enabled = $${privateEnabled}; AllowInboundRules = 'True'; AllowLocalFirewallRules = 'True' }
}
function Get-NetFirewallApplicationFilter {
  [CmdletBinding()]
  param($PolicyStore, $Program)
  if ($PolicyStore -eq 'RSOP') {
    ${
      rsopError
        ? `Write-Error -Message 'Access is denied.' -Category PermissionDenied -ErrorId 'Windows System Error 5,Get-NetFirewallApplicationFilter'; return`
        : rsopRules.length > 0
          ? `$rawRsop = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${rsopRulesJsonBase64}'))
             $parsedRsop = @($rawRsop | ConvertFrom-Json)
             return @($parsedRsop | ForEach-Object { $_ })`
          : `Write-Error -Message 'No MSFT_NetApplicationFilter objects found.' -Category ObjectNotFound -ErrorId 'CmdletizationQuery_NotFound_AppPath,Get-NetFirewallApplicationFilter'; return`
    }
  }
  Write-Error -Message 'Access is denied.' -Category PermissionDenied -ErrorId 'Windows System Error 5,Get-NetFirewallApplicationFilter'
}
function Get-NetFirewallRule {
  [CmdletBinding()]
  param([Parameter(ValueFromPipeline = $true)]$InputObject)
  process {
    [pscustomobject]@{
      Enabled = $InputObject.enabled
      Direction = $InputObject.direction
      Profile = $InputObject.profile
      Action = $InputObject.action
      Protocol = $InputObject.protocol
      LocalPort = $InputObject.localPort
      RemoteAddress = $InputObject.remoteAddress
    }
  }
}
function Get-NetFirewallPortFilter {
  [CmdletBinding()]
  param([Parameter(ValueFromPipeline = $true)]$InputObject)
  process {
    [pscustomobject]@{ Protocol = $InputObject.Protocol; LocalPort = $InputObject.LocalPort }
  }
}
function Get-NetFirewallAddressFilter {
  [CmdletBinding()]
  param([Parameter(ValueFromPipeline = $true)]$InputObject)
  process {
    [pscustomobject]@{ RemoteAddress = $InputObject.RemoteAddress }
  }
}
`
    : ''

  const ipStub = localAddress
    ? `
function Get-NetIPAddress { [pscustomobject]@{ IPAddress = '${localAddress}'; PrefixLength = ${localPrefixLength}; InterfaceIndex = 7 } }
function Get-NetConnectionProfile { [pscustomobject]@{ NetworkCategory = '${networkCategory}' } }
`
    : ''

  const comBody = comError
    ? `throw '${comError.replace(/'/g, "''")}'`
    : `
      $rawJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${rulesJsonBase64}'))
      $mockRules = @(foreach ($item in ($rawJson | ConvertFrom-Json)) {
        [pscustomobject]@{
          Enabled = [bool]$item.enabled
          Direction = [int]$item.direction
          Profiles = [int]$item.profiles
          Action = [int]$item.action
          Protocol = [int]$item.protocol
          LocalPorts = $item.localPorts
          RemoteAddresses = $item.remoteAddresses
          ApplicationName = $item.applicationName
        }
      })
      $fwMock = New-Object psobject -Property @{
        Rules = $mockRules
        LocalPolicyModifyState = ${localPolicyModifyState}
      }
      $fwMock | Add-Member -MemberType ScriptMethod -Name FirewallEnabled -Value { param($p) if ($p -eq 2) { return $${privateEnabled} } return $true }
      $fwMock | Add-Member -MemberType ScriptMethod -Name BlockAllInboundTraffic -Value { param($p) if ($p -eq 2) { return $${blockAllInbound} } return $false }
      return $fwMock
    `

  return `
${netSecurityStub}
${ipStub}
function New-Object {
  param(
    [Parameter(Position = 0)][string]$TypeName,
    [string]$ComObject,
    [object[]]$ArgumentList,
    [hashtable]$Property
  )
  if ($ComObject -eq 'HNetCfg.FwPolicy2') {
    ${comBody}
  }
  $params = @{}
  if ($PSBoundParameters.ContainsKey('TypeName')) { $params.TypeName = $TypeName }
  if ($PSBoundParameters.ContainsKey('ComObject')) { $params.ComObject = $ComObject }
  if ($PSBoundParameters.ContainsKey('ArgumentList')) { $params.ArgumentList = $ArgumentList }
  if ($PSBoundParameters.ContainsKey('Property')) { $params.Property = $Property }
  Microsoft.PowerShell.Utility\\New-Object @params
}
`
}

describe('hasSufficientWindowsFirewallRemoteScope', () => {
  it('accepts COM wildcard (*) and comma-separated remote address lists covering the local subnet', () => {
    expect(hasSufficientWindowsFirewallRemoteScope([{ remoteAddresses: ['*'] }], null, null)).toBe(
      true
    )
    expect(
      hasSufficientWindowsFirewallRemoteScope(
        [{ remoteAddresses: ['10.0.0.0/255.0.0.0,192.168.1.0/255.255.255.0'] }],
        '192.168.1.42',
        24
      )
    ).toBe(true)
    expect(
      hasSufficientWindowsFirewallRemoteScope(
        [{ remoteAddresses: ['192.168.1.42/255.255.255.255'] }],
        '192.168.1.42',
        24
      )
    ).toBe(false)
  })
})

describe('inspectWindowsMobileFirewall', () => {
  it('returns unsupported when not running as packaged Windows build or without a port', async () => {
    await expect(
      inspectWindowsMobileFirewall(6768, undefined, {
        platform: 'linux',
        isPackaged: true,
        executablePath: '/usr/bin/orca'
      })
    ).resolves.toEqual({ supported: false })

    await expect(
      inspectWindowsMobileFirewall(null, undefined, {
        platform: 'win32',
        isPackaged: true,
        executablePath: 'C:\\Program Files\\Orca\\Orca.exe'
      })
    ).resolves.toEqual({ supported: false })
  })

  it('returns unavailable status when PowerShell execution fails', async () => {
    const result = await inspectWindowsMobileFirewall(6768, undefined, {
      platform: 'win32',
      isPackaged: true,
      executablePath: 'C:\\Program Files\\Orca\\Orca.exe',
      runPowerShell: async () => {
        throw new Error('COM unavailable')
      }
    })
    expect(result).toEqual({
      supported: true,
      port: 6768,
      ruleAllowed: false,
      blockingRuleDetected: false,
      privateFirewallEnabled: true,
      networkCategory: 'unknown',
      inspectionAvailable: false
    })
  })
})

describe.runIf(process.platform === 'win32')(
  'inspectWindowsMobileFirewall on real Windows PowerShell',
  () => {
    const exePath = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\orca\\Orca.exe'

    it('detects existing Private Allow rules when non-elevated Get-NetFirewallApplicationFilter denies access', async () => {
      const preamble = buildComMockPreamble({
        rules: [
          {
            enabled: true,
            direction: 1,
            profiles: 2,
            action: 1,
            protocol: 6,
            localPorts: '6768',
            remoteAddresses: '*',
            applicationName: exePath.toLowerCase()
          }
        ],
        localAddress: '192.168.1.42',
        localPrefixLength: 24,
        networkCategory: 'Private'
      })

      const result = await inspectWindowsMobileFirewall(6768, '192.168.1.42', {
        platform: 'win32',
        isPackaged: true,
        executablePath: exePath,
        runPowerShell: (script) => runPowerShellScript(`${preamble}\n${script}`)
      })

      expect(result).toEqual({
        supported: true,
        port: 6768,
        ruleAllowed: true,
        blockingRuleDetected: false,
        privateFirewallEnabled: true,
        networkCategory: 'private',
        inspectionAvailable: true
      })
    })

    it('detects inbound Private Block rules when non-elevated NetSecurity queries are denied', async () => {
      const preamble = buildComMockPreamble({
        rules: [
          {
            enabled: true,
            direction: 1,
            profiles: 2,
            action: 1,
            protocol: 6,
            localPorts: '6768',
            remoteAddresses: '*',
            applicationName: exePath
          },
          {
            enabled: true,
            direction: 1,
            profiles: 0x7fffffff,
            action: 0,
            protocol: 6,
            localPorts: '*',
            remoteAddresses: '*',
            applicationName: exePath
          }
        ]
      })

      const result = await inspectWindowsMobileFirewall(6768, undefined, {
        platform: 'win32',
        isPackaged: true,
        executablePath: exePath,
        runPowerShell: (script) => runPowerShellScript(`${preamble}\n${script}`)
      })

      expect(result).toEqual({
        supported: true,
        port: 6768,
        ruleAllowed: false,
        blockingRuleDetected: true,
        privateFirewallEnabled: true,
        networkCategory: 'unknown',
        inspectionAvailable: true
      })
    })

    it('matches port ranges, comma-separated scopes, env-expanded paths, and ignores non-matching rules', async () => {
      const envExePath = `${process.env.LOCALAPPDATA}\\Programs\\orca\\Orca.exe`
      const preamble = buildComMockPreamble({
        rules: [
          // Public-only Block must not trigger Private blockingRuleDetected
          {
            enabled: true,
            direction: 1,
            profiles: 4,
            action: 0,
            protocol: 6,
            localPorts: '*',
            remoteAddresses: '*',
            applicationName: envExePath
          },
          // Disabled Block must be ignored
          {
            enabled: false,
            direction: 1,
            profiles: 2,
            action: 0,
            protocol: 6,
            localPorts: '*',
            remoteAddresses: '*',
            applicationName: envExePath
          },
          // Outbound Allow must be ignored
          {
            enabled: true,
            direction: 2,
            profiles: 2,
            action: 1,
            protocol: 6,
            localPorts: '6768',
            remoteAddresses: '*',
            applicationName: envExePath
          },
          // UDP Allow must be ignored
          {
            enabled: true,
            direction: 1,
            profiles: 2,
            action: 1,
            protocol: 17,
            localPorts: '6768',
            remoteAddresses: '*',
            applicationName: envExePath
          },
          // Built-in non-path ApplicationName must not throw
          {
            enabled: true,
            direction: 1,
            profiles: 2,
            action: 0,
            protocol: 6,
            localPorts: '*',
            remoteAddresses: '*',
            applicationName: 'System'
          },
          // Valid Allow using %LOCALAPPDATA%, port range, and comma-separated remote scopes
          {
            enabled: true,
            direction: 1,
            profiles: 6,
            action: 1,
            protocol: 6,
            localPorts: '80,6700-6800',
            remoteAddresses: '10.0.0.0/255.0.0.0,192.168.1.0/255.255.255.0',
            applicationName: '%LOCALAPPDATA%\\Programs\\orca\\Orca.exe'
          }
        ],
        localAddress: '192.168.1.42',
        localPrefixLength: 24,
        networkCategory: 'Private'
      })

      const result = await inspectWindowsMobileFirewall(6768, '192.168.1.42', {
        platform: 'win32',
        isPackaged: true,
        executablePath: envExePath,
        runPowerShell: (script) => runPowerShellScript(`${preamble}\n${script}`)
      })

      expect(result).toEqual({
        supported: true,
        port: 6768,
        ruleAllowed: true,
        blockingRuleDetected: false,
        privateFirewallEnabled: true,
        networkCategory: 'private',
        inspectionAvailable: true
      })
    })

    it('reports ruleAllowed false when BlockAllInboundTraffic is enabled on the Private profile', async () => {
      const preamble = buildComMockPreamble({
        rules: [
          {
            enabled: true,
            direction: 1,
            profiles: 2,
            action: 1,
            protocol: 6,
            localPorts: '6768',
            remoteAddresses: '*',
            applicationName: exePath
          }
        ],
        blockAllInbound: true
      })

      const result = await inspectWindowsMobileFirewall(6768, undefined, {
        platform: 'win32',
        isPackaged: true,
        executablePath: exePath,
        runPowerShell: (script) => runPowerShellScript(`${preamble}\n${script}`)
      })

      expect(result).toEqual({
        supported: true,
        port: 6768,
        ruleAllowed: false,
        blockingRuleDetected: false,
        privateFirewallEnabled: true,
        networkCategory: 'unknown',
        inspectionAvailable: true
      })
    })

    it('matches Any protocol (256) with null LocalPorts and reports disabled Private firewall', async () => {
      const preamble = buildComMockPreamble({
        rules: [
          {
            enabled: true,
            direction: 1,
            profiles: 2,
            action: 1,
            protocol: 256,
            localPorts: null,
            remoteAddresses: null,
            applicationName: exePath
          }
        ],
        privateEnabled: false
      })

      const result = await inspectWindowsMobileFirewall(6768, undefined, {
        platform: 'win32',
        isPackaged: true,
        executablePath: exePath,
        runPowerShell: (script) => runPowerShellScript(`${preamble}\n${script}`)
      })

      expect(result).toEqual({
        supported: true,
        port: 6768,
        ruleAllowed: true,
        blockingRuleDetected: false,
        privateFirewallEnabled: false,
        networkCategory: 'unknown',
        inspectionAvailable: true
      })
    })

    it('fails closed to inspectionAvailable false when HNetCfg.FwPolicy2 throws', async () => {
      const preamble = buildComMockPreamble({
        rules: [],
        comError: 'Firewall service is stopped'
      })

      const result = await inspectWindowsMobileFirewall(6768, undefined, {
        platform: 'win32',
        isPackaged: true,
        executablePath: exePath,
        runPowerShell: (script) => runPowerShellScript(`${preamble}\n${script}`)
      })

      expect(result).toEqual({
        supported: true,
        port: 6768,
        ruleAllowed: false,
        blockingRuleDetected: false,
        privateFirewallEnabled: true,
        networkCategory: 'unknown',
        inspectionAvailable: false
      })
    })

    it('fails closed to inspectionAvailable false when LocalPolicyModifyState is overridden by Group Policy', async () => {
      const preamble = buildComMockPreamble({
        rules: [
          {
            enabled: true,
            direction: 1,
            profiles: 2,
            action: 1,
            protocol: 6,
            localPorts: '6768',
            remoteAddresses: '*',
            applicationName: exePath
          }
        ],
        localPolicyModifyState: 1
      })

      const result = await inspectWindowsMobileFirewall(6768, undefined, {
        platform: 'win32',
        isPackaged: true,
        executablePath: exePath,
        runPowerShell: (script) => runPowerShellScript(`${preamble}\n${script}`)
      })

      expect(result).toEqual({
        supported: true,
        port: 6768,
        ruleAllowed: false,
        blockingRuleDetected: false,
        privateFirewallEnabled: true,
        networkCategory: 'unknown',
        inspectionAvailable: false
      })
    })

    it('ignores local Allow rules when RSOP Group Policy disables local firewall rule merging', async () => {
      const preamble = buildComMockPreamble({
        rules: [
          {
            enabled: true,
            direction: 1,
            profiles: 2,
            action: 1,
            protocol: 6,
            localPorts: '6768',
            remoteAddresses: '*',
            applicationName: exePath
          }
        ],
        rsopProfile: {
          allowLocalFirewallRules: 'False'
        }
      })

      const result = await inspectWindowsMobileFirewall(6768, undefined, {
        platform: 'win32',
        isPackaged: true,
        executablePath: exePath,
        runPowerShell: (script) => runPowerShellScript(`${preamble}\n${script}`)
      })

      expect(result).toEqual({
        supported: true,
        port: 6768,
        ruleAllowed: false,
        blockingRuleDetected: false,
        privateFirewallEnabled: true,
        networkCategory: 'unknown',
        inspectionAvailable: true
      })
    })

    it('detects GPO inbound Private Block rules from RSOP even when a local Allow rule exists', async () => {
      const preamble = buildComMockPreamble({
        rules: [
          {
            enabled: true,
            direction: 1,
            profiles: 2,
            action: 1,
            protocol: 6,
            localPorts: '6768',
            remoteAddresses: '*',
            applicationName: exePath
          }
        ],
        rsopRules: [
          {
            enabled: 'True',
            direction: 'Inbound',
            profile: 'Private',
            action: 'Block',
            protocol: 'TCP',
            localPort: 'Any',
            remoteAddress: 'Any'
          }
        ]
      })

      const result = await inspectWindowsMobileFirewall(6768, undefined, {
        platform: 'win32',
        isPackaged: true,
        executablePath: exePath,
        runPowerShell: (script) => runPowerShellScript(`${preamble}\n${script}`)
      })

      expect(result).toEqual({
        supported: true,
        port: 6768,
        ruleAllowed: false,
        blockingRuleDetected: true,
        privateFirewallEnabled: true,
        networkCategory: 'unknown',
        inspectionAvailable: true
      })
    })

    it('applies RSOP GPO profile overrides over local FirewallEnabled and AllowInboundRules', async () => {
      const preamble = buildComMockPreamble({
        rules: [
          {
            enabled: true,
            direction: 1,
            profiles: 2,
            action: 1,
            protocol: 6,
            localPorts: '6768',
            remoteAddresses: '*',
            applicationName: exePath
          }
        ],
        privateEnabled: false,
        rsopProfile: {
          enabled: 'True',
          allowInboundRules: 'False'
        }
      })

      const result = await inspectWindowsMobileFirewall(6768, undefined, {
        platform: 'win32',
        isPackaged: true,
        executablePath: exePath,
        runPowerShell: (script) => runPowerShellScript(`${preamble}\n${script}`)
      })

      expect(result).toEqual({
        supported: true,
        port: 6768,
        ruleAllowed: false,
        blockingRuleDetected: false,
        privateFirewallEnabled: true,
        networkCategory: 'unknown',
        inspectionAvailable: true
      })
    })

    it('fails closed to inspectionAvailable false when RSOP policy queries are denied', async () => {
      const preamble = buildComMockPreamble({
        rules: [
          {
            enabled: true,
            direction: 1,
            profiles: 2,
            action: 1,
            protocol: 6,
            localPorts: '6768',
            remoteAddresses: '*',
            applicationName: exePath
          }
        ],
        rsopError: true
      })

      const result = await inspectWindowsMobileFirewall(6768, undefined, {
        platform: 'win32',
        isPackaged: true,
        executablePath: exePath,
        runPowerShell: (script) => runPowerShellScript(`${preamble}\n${script}`)
      })

      expect(result).toEqual({
        supported: true,
        port: 6768,
        ruleAllowed: false,
        blockingRuleDetected: false,
        privateFirewallEnabled: true,
        networkCategory: 'unknown',
        inspectionAvailable: false
      })
    })

    it('executes cleanly against the real Windows Firewall COM policy without elevation', async () => {
      const result = await inspectWindowsMobileFirewall(6768, undefined, {
        platform: 'win32',
        isPackaged: true,
        executablePath: 'C:\\OrcaFirewallProbeNonExistent\\Orca.exe'
      })

      expect(result.supported).toBe(true)
      if (result.supported) {
        expect(result.inspectionAvailable).toBe(true)
        expect(result.ruleAllowed).toBe(false)
        expect(result.blockingRuleDetected).toBe(false)
      }
    })
  }
)
