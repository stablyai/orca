type Address = { value: string }

/** Command value of the row that opens the custom address dialog. */
export const ADD_CUSTOM_ADDRESS_COMMAND = 'add-custom-address'

// Why prefixes: the same address may be both detected and saved, and each row needs its own value.
export function detectedAddressCommand(address: string): string {
  return `detected:${address}`
}

export function customAddressCommand(address: string): string {
  return `custom:${address}`
}

export function firstAddressCommand(
  firstDetected: Address | undefined,
  firstCustom: Address | undefined
): string {
  if (firstDetected) {
    return detectedAddressCommand(firstDetected.value)
  }
  return firstCustom ? customAddressCommand(firstCustom.value) : ADD_CUSTOM_ADDRESS_COMMAND
}

export function isListedAddressCommand(
  command: string,
  options: readonly Address[],
  customOptions: readonly Address[]
): boolean {
  return (
    command === ADD_CUSTOM_ADDRESS_COMMAND ||
    options.some((option) => command === detectedAddressCommand(option.value)) ||
    customOptions.some((option) => command === customAddressCommand(option.value))
  )
}
