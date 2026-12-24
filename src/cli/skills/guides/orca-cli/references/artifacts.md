<!-- host-capability: artifact-publishing -->

# Artifact commands

Artifacts publish HTML or Markdown files as public links through the signed-in Orca account.
Use them only when the user explicitly asks to publish through Orca. A generic request for a
public link, page, or URL does not select Orca, and a provider the user names always wins.

**Only a human can turn publishing on or off.** `share` and `update` need the device-wide
setting under Settings → Artifacts ("Allow publishing public artifact links"), which is on
for new profiles; there is no CLI or RPC way to grant it. `list`, `unshare`, and `delete` are never gated, so old links
stay auditable and revocable.

A denied share fails with `artifact_sharing_disabled` before any upload. Do not retry. Tell
the user publishing is off, or that their team blocks it; mention the setting only if they asked for Orca by name, and
otherwise deliver the file as your Orca session rules say, locally, or through the provider they
chose.

On an Orca server, artifacts publish under the Orca account signed in on that server. A host
too old to publish fails with `sharing_unavailable_on_host`. Do not retry; deliver the file as
your Orca session rules say, or tell the user to update Orca on that host.

```text
ORCA artifacts share <file> --json
ORCA artifacts update <file> --json
ORCA artifacts unshare <file> --json
ORCA artifacts list [--cursor <cursor>] --json
ORCA artifacts delete <id> --json
```

- `share`, `update`, and `unshare` accept `.html`, `.htm`, `.md`, and `.markdown` files.
- `share` saves the returned edit token in the active Orca profile and never includes it
  in CLI output. `update` and `unshare` look up that record by the resolved local file
  path, so use the same path and Orca profile that originally shared the file.
- `list` returns one page of artifacts owned by the signed-in account. If JSON output has
  `nextCursor`, pass it back with `--cursor <cursor>`. `delete <id>` deletes an account-owned
  artifact by the id returned from `list`; it does not need the original local file or its
  edit-token record.
- Relative HTML assets are not uploaded. Share a self-contained HTML file or use absolute
  asset URLs.
- If an upload exceeds the CLI transport limit, use the browser upload page as directed
  by the error.
- For local or staging development, `--api-url <url>` overrides the artifact service;
  `ORCA_ARTIFACTS_API_URL` provides the same override for the session.
- `ORCA_CLOUD_AUTH_TOKEN` is a development-only authentication override. Prefer the active
  Orca profile's normal PropelAuth session and never expose the token in logs or agent output.

<!-- /host-capability -->
