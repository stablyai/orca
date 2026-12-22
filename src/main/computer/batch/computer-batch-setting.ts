/** Reads the experimental switch by name: the runtime store's settings contract lists only the keys its mocks need. */
export function isComputerBatchEnabled(settings: object): boolean {
  return 'experimentalComputerBatch' in settings && settings.experimentalComputerBatch === true
}
