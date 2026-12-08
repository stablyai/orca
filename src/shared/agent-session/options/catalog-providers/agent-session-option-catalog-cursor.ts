// Wire shim: orca-cloud pins desktop source at an older SHA and imports this path, which upstream renamed to
// agent-session-option-catalog-gemini-cursor.ts when Gemini came back (#57499). Remove once orca-cloud's desktop pin
// bump imports the new path.
export {
  CURSOR_CLI_MODEL_SUFFIX,
  CURSOR_SESSION_OPTION_CATALOG
} from './agent-session-option-catalog-gemini-cursor'
