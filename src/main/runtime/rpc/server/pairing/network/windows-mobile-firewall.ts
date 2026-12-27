import { execFile } from 'node:child_process'
import { windowsPowerShellPath, windowsSystemRoot } from '@orca/process-host/windows-system-binary'
import type {
  WindowsMobileFirewallRepairResult,
  WindowsMobileFirewallStatus,
  WindowsNetworkCategory
} from '../../../../../../shared/remote-runtime/pairing/windows-mobile-firewall'
import { quotePowerShellLiteral } from '../../../../../../shared/shell/launch/powershell-native-argument'
import { hasSufficientWindowsFirewallRemoteScope } from './windows-firewall-remote-scope'

const FIREWALL_RULE_NAME = 'Orca.MobilePairing'
const FIREWALL_RULE_DISPLAY_NAME = 'Orca Mobile Pairing'
const POWERSHELL_TIMEOUT_MS = 10_000
const ELEVATION_TIMEOUT_MS = 5 * 60_000

type PowerShellRunner = (script: string, timeoutMs: number) => Promise<string>

export type WindowsMobileFirewallEnvironment = {
  platform: NodeJS.Platform
  isPackaged: boolean
  executablePath: string
  systemRoot?: string
  runPowerShell?: PowerShellRunner
}

type FirewallInspection = {
  matchingRuleScopes?: unknown
  blockingRuleDetected?: unknown
  localAddress?: unknown
  localPrefixLength?: unknown
  privateFirewallEnabled: boolean
  networkCategory: string
}

type ElevationResult = {
  launched: boolean
  exitCode?: number
  nativeErrorCode?: number
}

export async function inspectWindowsMobileFirewall(
  port: number | null,
  address: string | undefined,
  environment: WindowsMobileFirewallEnvironment = defaultEnvironment()
): Promise<WindowsMobileFirewallStatus> {
  if (!isSupported(environment, port)) {
    return { supported: false }
  }

  try {
    const stdout = await getRunner(environment)(
      buildInspectionScript(port, environment.executablePath, address),
      POWERSHELL_TIMEOUT_MS
    )
    const result = JSON.parse(stdout.trim()) as FirewallInspection
    // Why: the phone address is unknown before pairing, so any matching Block
    // rule must fail this advisory check closed instead of risking false success.
    const blockingRuleDetected = result.blockingRuleDetected === true
    return {
      supported: true,
      port,
      ruleAllowed:
        !blockingRuleDetected &&
        hasSufficientWindowsFirewallRemoteScope(
          result.matchingRuleScopes,
          result.localAddress,
          result.localPrefixLength
        ),
      blockingRuleDetected,
      privateFirewallEnabled: result.privateFirewallEnabled !== false,
      networkCategory: parseNetworkCategory(result.networkCategory),
      inspectionAvailable: true
    }
  } catch {
    // Why: firewall inspection is advisory; unavailable PowerShell or managed
    // policy must not block pairing or remove the explicit repair option.
    return unavailableStatus(port)
  }
}

export async function repairWindowsMobileFirewall(
  port: number | null,
  environment: WindowsMobileFirewallEnvironment = defaultEnvironment()
): Promise<WindowsMobileFirewallRepairResult> {
  if (!isSupported(environment, port)) {
    return { ok: false, reason: 'unsupported' }
  }

  const powershellPath = getWindowsPowerShellPath(environment.systemRoot)
  const elevatedScript = buildRepairScript(port, environment.executablePath)
  const outerScript = buildElevationScript(powershellPath, encodePowerShell(elevatedScript))
  try {
    const stdout = await getRunner(environment)(outerScript, ELEVATION_TIMEOUT_MS)
    const result = JSON.parse(stdout.trim()) as ElevationResult
    if (!result.launched && result.nativeErrorCode === 1223) {
      return { ok: false, reason: 'cancelled' }
    }
    return result.launched && result.exitCode === 0 ? { ok: true } : { ok: false, reason: 'failed' }
  } catch {
    return { ok: false, reason: 'failed' }
  }
}

export function getWebSocketPort(endpoint: string | null): number | null {
  if (!endpoint) {
    return null
  }
  try {
    const parsed = new URL(endpoint)
    const port = Number(parsed.port)
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null
  } catch {
    return null
  }
}

function defaultEnvironment(): WindowsMobileFirewallEnvironment {
  return {
    platform: process.platform,
    // Why: direct helper calls must fail closed; the IPC integration opts in
    // only after Electron confirms this is a packaged Windows build.
    isPackaged: false,
    executablePath: process.execPath,
    systemRoot: windowsSystemRoot()
  }
}

function isSupported(
  environment: WindowsMobileFirewallEnvironment,
  port: number | null
): port is number {
  // Why: development Electron paths are transient and must never be persisted
  // into an elevated firewall rule that outlives the checkout.
  return environment.platform === 'win32' && environment.isPackaged && port !== null
}

function unavailableStatus(port: number): WindowsMobileFirewallStatus {
  return {
    supported: true,
    port,
    ruleAllowed: false,
    blockingRuleDetected: false,
    privateFirewallEnabled: true,
    networkCategory: 'unknown',
    inspectionAvailable: false
  }
}

function parseNetworkCategory(value: string): WindowsNetworkCategory {
  if (value === 'Private') {
    return 'private'
  }
  if (value === 'Public') {
    return 'public'
  }
  if (value === 'DomainAuthenticated') {
    return 'domain'
  }
  return 'unknown'
}

function buildInspectionScript(port: number, executablePath: string, address?: string): string {
  const addressLookup = address
    ? `
try {
  $ip = Get-NetIPAddress -IPAddress ${quotePowerShellLiteral(address)} -ErrorAction Stop | Select-Object -First 1
  $localAddress = [string]$ip.IPAddress
  $localPrefixLength = [int]$ip.PrefixLength
  $profile = Get-NetConnectionProfile -InterfaceIndex $ip.InterfaceIndex -ErrorAction Stop | Select-Object -First 1
  if ($profile) { $networkCategory = [string]$profile.NetworkCategory }
} catch {}`
    : ''
  // Elevated runs query ActiveStore (GPO + local merged). Standard users lack CIM access to ActiveStore
  // (System Error 5), so they combine RSOP (readable without elevation for GPO profile/rules) with
  // HNetCfg.FwPolicy2 for local rules, failing closed whenever policy overrides or blocks local rules.
  return `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$state = @{
  matchingRuleScopes = @()
  blockingRuleDetected = $false
}
$targetProgram = [IO.Path]::GetFullPath(${quotePowerShellLiteral(executablePath)})
function Test-OrcaPortMatch([object]$ports, [int]$targetPort) {
  $values = @($ports | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
  if ($values.Count -eq 0) { return $true }
  foreach ($entry in $values) {
    foreach ($token in ([string]$entry).Split(',')) {
      $part = $token.Trim()
      if ($part -eq '*' -or $part -ieq 'Any' -or $part -eq [string]$targetPort) { return $true }
      if ($part -match '^(\\d{1,5})-(\\d{1,5})$' -and [int]$Matches[1] -le $targetPort -and $targetPort -le [int]$Matches[2]) { return $true }
    }
  }
  return $false
}
function Add-OrcaNetSecurityRules([object[]]$netRules, [int]$targetPort, [bool]$blockAllInbound, [hashtable]$acc) {
  foreach ($rule in $netRules) {
    $portFilter = $rule | Get-NetFirewallPortFilter
    $protocol = [string]$portFilter.Protocol
    $profile = [string]$rule.Profile
    $portMatches = Test-OrcaPortMatch $portFilter.LocalPort $targetPort
    if (($protocol -eq 'Any' -or $protocol -eq 'TCP' -or $protocol -eq '6') -and ($profile -eq 'Any' -or $profile -match 'Private') -and $portMatches) {
      if ([string]$rule.Action -eq 'Block') {
        $acc.blockingRuleDetected = $true
      } elseif ([string]$rule.Action -eq 'Allow' -and -not $blockAllInbound) {
        $addressFilter = $rule | Get-NetFirewallAddressFilter
        $acc.matchingRuleScopes += [pscustomobject]@{
          remoteAddresses = @($addressFilter.RemoteAddress | ForEach-Object { [string]$_ })
        }
      }
    }
  }
}
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$useComFallback = -not $isAdmin
$privateFirewallEnabled = $true
if ($isAdmin) {
  $rules = @()
  try {
    $appFilters = @(Get-NetFirewallApplicationFilter -PolicyStore ActiveStore -Program $targetProgram -ErrorAction Stop)
    if ($appFilters.Count -gt 0) {
      $rules = @($appFilters | Get-NetFirewallRule -ErrorAction Stop | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' })
    }
  } catch {
    if ($_.CategoryInfo.Category -eq 'ObjectNotFound') {
      $rules = @()
    } elseif ($_.CategoryInfo.Category -eq 'PermissionDenied' -or $_.FullyQualifiedErrorId -like 'Windows System Error 5,*') {
      $useComFallback = $true
    } else {
      throw
    }
  }
  if (-not $useComFallback) {
    $privateProfile = Get-NetFirewallProfile -PolicyStore ActiveStore -Name Private
    $privateFirewallEnabled = [bool]$privateProfile.Enabled
    $blockAllPrivateInbound = [string]$privateProfile.AllowInboundRules -eq 'False'
    Add-OrcaNetSecurityRules $rules ${port} $blockAllPrivateInbound $state
  }
}
if ($useComFallback) {
  $rsopProfile = $null
  try {
    $rsopProfile = Get-NetFirewallProfile -PolicyStore RSOP -Name Private -ErrorAction Stop
  } catch {
    if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }
  }
  $rsopRules = @()
  try {
    $rsopFilters = @(Get-NetFirewallApplicationFilter -PolicyStore RSOP -Program $targetProgram -ErrorAction Stop)
    if ($rsopFilters.Count -gt 0) {
      $rsopRules = @($rsopFilters | Get-NetFirewallRule -ErrorAction Stop | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' })
    }
  } catch {
    if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }
  }
  $fw = New-Object -ComObject HNetCfg.FwPolicy2
  $privateFirewallEnabled = [bool]$fw.FirewallEnabled(2)
  $blockAllPrivateInbound = [bool]$fw.BlockAllInboundTraffic(2)
  $localRulesDisabledByPolicy = $false
  if ($null -ne $rsopProfile) {
    if ([string]$rsopProfile.Enabled -eq 'True') { $privateFirewallEnabled = $true }
    elseif ([string]$rsopProfile.Enabled -eq 'False') { $privateFirewallEnabled = $false }
    if ([string]$rsopProfile.AllowInboundRules -eq 'False') { $blockAllPrivateInbound = $true }
    if ([string]$rsopProfile.AllowLocalFirewallRules -eq 'False') { $localRulesDisabledByPolicy = $true }
  }
  Add-OrcaNetSecurityRules $rsopRules ${port} $blockAllPrivateInbound $state
  if ($fw.LocalPolicyModifyState -ne 0) {
    if (-not $state.blockingRuleDetected) {
      throw 'Windows Firewall local policy is overridden or blocked by policy'
    }
  } elseif (-not $localRulesDisabledByPolicy) {
    foreach ($rule in $fw.Rules) {
      if (-not $rule.Enabled -or $rule.Direction -ne 1 -or ($rule.Profiles -band 2) -eq 0) { continue }
      $app = $rule.ApplicationName
      if ([string]::IsNullOrEmpty($app)) { continue }
      $expandedApp = [Environment]::ExpandEnvironmentVariables($app)
      if (-not [IO.Path]::IsPathRooted($expandedApp)) { continue }
      try {
        if ([IO.Path]::GetFullPath($expandedApp) -ine $targetProgram) { continue }
      } catch { continue }
      $protocol = $rule.Protocol
      if ($protocol -ne 256 -and $protocol -ne 6) { continue }
      if (-not (Test-OrcaPortMatch $rule.LocalPorts ${port})) { continue }
      if ($rule.Action -eq 0) {
        $state.blockingRuleDetected = $true
      } elseif ($rule.Action -eq 1 -and -not $blockAllPrivateInbound) {
        $rawRemote = [string]$rule.RemoteAddresses
        $remotes = if ([string]::IsNullOrWhiteSpace($rawRemote)) {
          @('Any')
        } else {
          @($rawRemote.Split(',') | ForEach-Object {
            $token = $_.Trim()
            if ($token -eq '*') { 'Any' } elseif ($token) { $token }
          })
        }
        $state.matchingRuleScopes += [pscustomobject]@{
          remoteAddresses = @($remotes)
        }
      }
    }
  }
}
$networkCategory = 'Unknown'${addressLookup}
[pscustomobject]@{
  matchingRuleScopes = @($state.matchingRuleScopes)
  blockingRuleDetected = $state.blockingRuleDetected
  localAddress = $localAddress
  localPrefixLength = $localPrefixLength
  privateFirewallEnabled = $privateFirewallEnabled
  networkCategory = $networkCategory
} | ConvertTo-Json -Depth 4 -Compress`
}

function buildRepairScript(port: number, executablePath: string): string {
  // Explicit Blocks outrank Allows; remove exact-app conflicts regardless of scope because the phone IP is unknown.
  return `$ErrorActionPreference = 'Stop'
$blockingRules = @(Get-NetFirewallApplicationFilter -Program ${quotePowerShellLiteral(executablePath)} -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' })
foreach ($rule in $blockingRules) {
  $portFilter = $rule | Get-NetFirewallPortFilter
  $protocol = [string]$portFilter.Protocol
  $profile = [string]$rule.Profile
  $portMatches = @($portFilter.LocalPort | Where-Object { [string]$_ -eq 'Any' -or [string]$_ -eq '${port}' }).Count -gt 0
  if (($protocol -eq 'Any' -or $protocol -eq 'TCP' -or $protocol -eq '6') -and ($profile -eq 'Any' -or $profile -match 'Private') -and $portMatches) {
    $rule | Remove-NetFirewallRule
  }
}
Get-NetFirewallRule -Name ${quotePowerShellLiteral(FIREWALL_RULE_NAME)} -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -Name ${quotePowerShellLiteral(FIREWALL_RULE_NAME)} -DisplayName ${quotePowerShellLiteral(FIREWALL_RULE_DISPLAY_NAME)} -Description 'Allows Orca Mobile to connect to this Orca desktop on private networks.' -Direction Inbound -Action Allow -Enabled True -Profile Private -Protocol TCP -LocalPort ${port} -Program ${quotePowerShellLiteral(executablePath)} -EdgeTraversalPolicy Block | Out-Null`
}

// Start-Process re-splits arguments and collapses path whitespace; base64 protects this elevated hop, while the direct Node argv path needs none.
function buildElevationScript(powershellPath: string, encodedRepairScript: string): string {
  return `$ErrorActionPreference = 'Stop'
try {
  $process = Start-Process -FilePath ${quotePowerShellLiteral(powershellPath)} -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', '${encodedRepairScript}') -Verb RunAs -Wait -PassThru
  [pscustomobject]@{ launched = $true; exitCode = $process.ExitCode } | ConvertTo-Json -Compress
} catch {
  [pscustomobject]@{ launched = $false; nativeErrorCode = $_.Exception.NativeErrorCode } | ConvertTo-Json -Compress
}`
}

function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

function getWindowsPowerShellPath(systemRoot?: string): string {
  return windowsPowerShellPath(systemRoot?.trim() ? { SystemRoot: systemRoot } : process.env)
}

function getRunner(environment: WindowsMobileFirewallEnvironment): PowerShellRunner {
  return environment.runPowerShell ?? createPowerShellRunner(environment.systemRoot)
}

function createPowerShellRunner(systemRoot?: string): PowerShellRunner {
  const powershellPath = getWindowsPowerShellPath(systemRoot)
  return (script, timeoutMs) =>
    new Promise((resolve, reject) => {
      execFile(
        powershellPath,
        // Why: argv reaches CreateProcess with no shell in between, so the script needs no base64
        // armouring — and plain `-Command` keeps this off EDR's encoded-PowerShell heuristics.
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
        (error, stdout) => {
          if (error) {
            reject(error)
            return
          }
          resolve(stdout)
        }
      )
    })
}
