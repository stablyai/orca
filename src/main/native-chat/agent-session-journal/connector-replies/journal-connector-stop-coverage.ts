// Whether the signed-in connector cloud tells a message a person's Stop takes back with the turn it
// stopped (replies.stopCovered). The connector's install sets it; until then, and for an older
// cloud, such a message stays paused in the queue as before.
let covers: () => boolean = () => false

export function installConnectorStopCoverage(read: () => boolean): void {
  covers = read
}

export const connectorStopCovers = (): boolean => covers()
