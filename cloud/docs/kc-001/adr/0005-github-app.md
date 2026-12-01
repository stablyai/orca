# ADR-0005: GitHub App with least privilege; bots keep acting as the owner

Status: proposed, 2026-11-30. Registration is an owner gate.

## Context

GitHub is the first production connector. Two things are needed from GitHub: repository events for installed repos, and a verified user identity to satisfy the trigger matcher (`actorId`, `botUserId`, `ownerUserId`) and the `fromOwner` rule. Existing Kairo bots do their repository work through the owner's local `gh` credentials; the cloud grants no repository write authority (`bot-preamble.ts:22`).

## Decision

Create one GitHub App with:

- permissions: metadata read, contents read, pull requests read, checks read, actions read;
- webhook events: `pull_request`, `pull_request_review`, `pull_request_review_comment`, `check_run`, `check_suite`;
- user authorization enabled (needed for identity and for `fromOwner`);
- no write permissions in v1.

Bots continue to act as the owner locally. The App is an event and identity source, not an actor.

## Consequences

- A compromised cloud cannot write to repositories, which materially lowers the value of attacking it.
- Some future capabilities (bot comments as the App, review submission by the App) require a new owner decision and a permission change, which forces reinstalls.
- `ownerUserId`/`botUserId` are GitHub numeric ids obtained at connect time; a user who never connects GitHub cannot be the subject of a GitHub rule, which matches today's behaviour.
- Installation scope is the owner's choice at install time; the service never enumerates beyond what the installation grants.

Full registration sheet: `cloud/docs/kc-001/github-app-requirements.md`.
