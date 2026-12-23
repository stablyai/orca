// Native menus may precede the first window. Registration lets a click run the deferred setup itself.
let registration: PromiseWithResolvers<void> | null = Promise.withResolvers<void>()

export function pendingUpdaterSetupRegistration(): Promise<void> | null {
  return registration?.promise ?? null
}

export function markUpdaterSetupRegistered(): void {
  registration?.resolve()
  registration = null
}
