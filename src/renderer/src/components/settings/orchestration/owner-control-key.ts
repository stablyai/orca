function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** A new owner control key and the SHA-256 the host keeps in its place. */
export async function createOwnerControlKey(): Promise<{ key: string; hash: string }> {
  const key = hex(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return { key, hash: hex(new Uint8Array(digest)) }
}

/** Copies a new key with the copy that clears after a minute, and returns the hash to keep. */
export async function copyNewOwnerControlKey(): Promise<string> {
  const { key, hash } = await createOwnerControlKey()
  await window.api.ui.writeSecretClipboardText(key)
  return hash
}
