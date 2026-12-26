export function mistralVibeAccountEnvironment(home: string): Record<string, string> {
  return {
    VIBE_HOME: home,
    VIBE_TOKEN_STORE: 'file',
    // Vibe's API-key keyring is global even with a separate VIBE_HOME.
    VIBE_TEST_DISABLE_KEYRING: '1',
    MISTRAL_API_KEY: ''
  }
}
