// The connections each paired desktop holds open through its forward, by host port. A pane streaming
// from a host port holds one while it shows, and its desktop closes it when the pane goes (a reload
// or crash included), so an open connection says that desktop is still watching.
type ClosingSocket = { on(event: 'close', listener: () => void): unknown }

const openByDevice = new Map<string, Map<number, number>>()

export function holdForwardConnection(device: string, port: number, socket: ClosingSocket): void {
  const ports = openByDevice.get(device) ?? new Map<number, number>()
  openByDevice.set(device, ports)
  ports.set(port, (ports.get(port) ?? 0) + 1)
  let closed = false
  socket.on('close', () => {
    if (closed) {
      return
    }
    closed = true
    const left = (ports.get(port) ?? 1) - 1
    if (left > 0) {
      ports.set(port, left)
      return
    }
    ports.delete(port)
    if (ports.size === 0 && openByDevice.get(device) === ports) {
      openByDevice.delete(device)
    }
  })
}

export function openForwardConnections(device: string, port: number): number {
  return openByDevice.get(device)?.get(port) ?? 0
}

export function holdsForwardConnection(device: string, ports: readonly number[]): boolean {
  return ports.some((port) => openForwardConnections(device, port) > 0)
}
