// A custom home alone still lets agy read and remove the computer's keychain login.
export const privateAgyEnvironment = (home: string) => ({
  GEMINI_HOME: home,
  AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1'
})
