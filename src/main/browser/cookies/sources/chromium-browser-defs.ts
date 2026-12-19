import type { BrowserSessionProfileSource } from '../../../../shared/browser/workspaces/browser-workspace-types'

export type ChromiumBrowserDef = {
  family: BrowserSessionProfileSource['browserFamily']
  label: string
  keychainService: string
  keychainAccount: string
  // Linux libsecret `application` attributes to probe; defaults to keychainAccount lowercased without spaces.
  linuxKeyringApplication?: string
  linuxKeyringApplications?: readonly string[]
  // Linux KWallet service and folder names.
  linuxKwalletEntry?: { service: string; folder: string }
  // XDG portal app ids for v12 keys: the Flatpak id, the id an unpatched Chromium registers, and '' (unregistered).
  linuxPortalAppIds?: readonly string[]
  linuxFlatpakId?: string
  // Snap profile roots relative to $HOME.
  linuxSnapRoots?: readonly string[]
  macRoot?: string
  winRoot?: string
  linuxRoot?: string
}

export const CHROMIUM_BROWSERS: ChromiumBrowserDef[] = [
  {
    family: 'chrome',
    label: 'Google Chrome',
    keychainService: 'Chrome Safe Storage',
    keychainAccount: 'Chrome',
    linuxKwalletEntry: { service: 'Chrome Safe Storage', folder: 'Chrome Keys' },
    linuxPortalAppIds: ['com.google.Chrome', ''],
    linuxFlatpakId: 'com.google.Chrome',
    macRoot: 'Google/Chrome',
    winRoot: 'Google/Chrome/User Data',
    linuxRoot: 'google-chrome'
  },
  {
    family: 'edge',
    label: 'Microsoft Edge',
    keychainService: 'Microsoft Edge Safe Storage',
    keychainAccount: 'Microsoft Edge',
    linuxKeyringApplications: ['chromium', 'microsoft-edge'],
    linuxKwalletEntry: { service: 'Chromium Safe Storage', folder: 'Chromium Keys' },
    linuxPortalAppIds: ['com.microsoft.Edge', 'org.chromium.Chromium', ''],
    linuxFlatpakId: 'com.microsoft.Edge',
    macRoot: 'Microsoft Edge',
    winRoot: 'Microsoft/Edge/User Data',
    linuxRoot: 'microsoft-edge'
  },
  {
    family: 'arc',
    label: 'Arc',
    keychainService: 'Arc Safe Storage',
    keychainAccount: 'Arc',
    macRoot: 'Arc/User Data'
  },
  {
    family: 'brave',
    label: 'Brave',
    keychainService: 'Brave Safe Storage',
    keychainAccount: 'Brave',
    linuxKeyringApplication: 'brave',
    linuxKwalletEntry: { service: 'Brave Safe Storage', folder: 'Brave Keys' },
    linuxPortalAppIds: ['com.brave.Browser', 'org.chromium.Chromium', ''],
    linuxFlatpakId: 'com.brave.Browser',
    linuxSnapRoots: ['snap/brave/current/.config/BraveSoftware/Brave-Browser'],
    macRoot: 'BraveSoftware/Brave-Browser',
    winRoot: 'BraveSoftware/Brave-Browser/User Data',
    linuxRoot: 'BraveSoftware/Brave-Browser'
  },
  {
    family: 'chromium',
    label: 'Chromium',
    keychainService: 'Chromium Safe Storage',
    keychainAccount: 'Chromium',
    linuxKeyringApplication: 'chromium',
    linuxKwalletEntry: { service: 'Chromium Safe Storage', folder: 'Chromium Keys' },
    linuxPortalAppIds: ['org.chromium.Chromium', ''],
    linuxFlatpakId: 'org.chromium.Chromium',
    linuxSnapRoots: ['snap/chromium/common/chromium'],
    macRoot: 'Chromium',
    winRoot: 'Chromium/User Data',
    linuxRoot: 'chromium'
  },
  {
    family: 'comet',
    label: 'Comet',
    keychainService: 'Comet Safe Storage',
    keychainAccount: 'Comet',
    macRoot: 'Comet',
    winRoot: 'Perplexity/Comet/User Data'
  },
  {
    family: 'helium',
    label: 'Helium',
    keychainService: 'Helium Storage Key',
    keychainAccount: 'Helium',
    macRoot: 'net.imput.helium'
    // Only the macOS install is verified.
  },
  {
    family: 'vivaldi',
    label: 'Vivaldi',
    keychainService: 'Vivaldi Safe Storage',
    keychainAccount: 'Vivaldi',
    macRoot: 'Vivaldi',
    winRoot: 'Vivaldi/User Data',
    linuxRoot: 'vivaldi',
    // Vivaldi on Linux keeps Chrome's keyring and KWallet entry names.
    linuxKeyringApplication: 'chrome',
    linuxKwalletEntry: { service: 'Chrome Safe Storage', folder: 'Chrome Keys' },
    linuxPortalAppIds: ['com.vivaldi.Vivaldi', 'org.chromium.Chromium', ''],
    linuxFlatpakId: 'com.vivaldi.Vivaldi',
    linuxSnapRoots: ['snap/vivaldi/current/.config/vivaldi']
  },
  {
    family: 'ego-lite',
    label: 'Ego Lite',
    // Keychain service and account are lowercase; Linux is omitted until Ego Lite ships there.
    keychainService: 'ego safe storage',
    keychainAccount: 'ego',
    macRoot: 'Citro Labs/ego lite',
    winRoot: 'Citro Labs/ego lite/User Data'
  }
]
