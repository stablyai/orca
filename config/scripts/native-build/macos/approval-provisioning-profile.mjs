export function assertApprovalProvisioningProfile(profile, team, now) {
  const group = `${team}.com.stablyai.orca.computer-use.approval`
  const entitlements = profile.entitlements
  const appID =
    entitlements?.['application-identifier'] ?? entitlements?.['com.apple.application-identifier']
  const aliasesAgree =
    !entitlements?.['application-identifier'] ||
    !entitlements?.['com.apple.application-identifier'] ||
    entitlements['application-identifier'] === entitlements['com.apple.application-identifier']
  const matchesApp =
    typeof appID === 'string' &&
    (appID === group ||
      (appID.startsWith(`${team}.`) &&
        appID.endsWith('.*') &&
        appID.indexOf('*') === appID.length - 1 &&
        group.startsWith(appID.slice(0, -1))))
  if (
    !Array.isArray(profile.teams) ||
    !profile.teams.includes(team) ||
    !aliasesAgree ||
    !matchesApp ||
    entitlements?.['com.apple.developer.team-identifier'] !== team ||
    !Array.isArray(entitlements?.['keychain-access-groups']) ||
    !entitlements['keychain-access-groups'].some(
      (value) => value === group || value === `${team}.*`
    ) ||
    !Number.isFinite(profile.expires) ||
    profile.expires <= now
  ) {
    throw new Error(
      'Privileged CUA profile does not authorize this application, signing team and keychain group'
    )
  }
}
