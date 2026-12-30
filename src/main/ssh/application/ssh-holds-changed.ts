let publish: (() => void) | undefined

export function setSshHoldsPublisher(listener: (() => void) | undefined): void {
  publish = listener
}

export function sshHoldsChanged(): void {
  publish?.()
}
