// Another chat's temporary instructions still sit where this chat would read them, so it must not open.
// Kept out of acp-instructions.ts so the opening rule can import it without a circular import.

export class AcpInstructionsLeftoverError extends Error {}
