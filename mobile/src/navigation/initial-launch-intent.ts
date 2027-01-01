const launch = { discarded: false, notificationTaken: false, followedLinks: new Set<string>() }

/** Whether to open the notification this launch came from: once, and not after Home was chosen over a crash. */
export function takeLaunchNotification(): boolean {
  if (launch.discarded || launch.notificationTaken) {
    return false
  }
  launch.notificationTaken = true
  return true
}

/** A link followed while the app runs: a root that mounts again still finds it as the one that opened the app. */
export function markLinkFollowed(url: string): void {
  launch.followedLinks.add(url)
}

/** Whether the link that opened the app is one nobody has followed yet. */
export function takeLaunchLink(url: string): boolean {
  if (launch.discarded || launch.followedLinks.has(url)) {
    return false
  }
  markLinkFollowed(url)
  return true
}

export function discardInitialLaunchIntent(): void {
  launch.discarded = true
}
