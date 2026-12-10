import type { AcpDialect } from './acp-dialect'

// Google answers a personal account it no longer serves through Gemini CLI with -32000 after the
// OAuth sign-in has already succeeded, so another sign-in only reaches the same refusal.
const RETIRED_INDIVIDUAL_TIER = /no longer supported for Gemini Code Assist for individuals/iu

// Failed prompts carry the model API's HTTP status as their error code.
export const GEMINI_ACP_DIALECT: AcpDialect = {
  authenticationRequired: (error) => error.code === 401,
  signInCannotClear: (error) => RETIRED_INDIVIDUAL_TIER.test(error.message),
  promptFailure: (error) => (error.code === 429 ? { stopReason: 'rate_limit' } : undefined),
  // Its ACP server reads a file only from a resource link and sends `@path` text on as typed.
  linksFileMentions: true
}
