# Shared API keys

The user keeps API keys in Settings > API keys. Agents use them through Orca and never see the value. When a task needs an API key, run `ORCA keys list --json`. When no listed key fits, ask the user to add one in Settings > API keys; never ask them to paste a key into the chat.

```text
ORCA keys list --json
ORCA http --key <name> https://api.example.com/v1/items --json
ORCA http --key <name> --method POST --header 'Content-Type: application/json' --data-stdin https://api.example.com/v1/items --json < body.json
ORCA http --key <name> --output report.pdf https://api.example.com/v1/report --json
ORCA keys run --key <name> [--key <name>]... -- <command> [args...]
```

Which one to use:

- One API call, or a few: `ORCA http --key`. Orca sends the request with the key attached and returns `{status, headers, body}`. Every copy of the key in the answer is replaced with `[redacted]`.
- A script or SDK that calls the API many times: `ORCA keys run --key <name> -- <command>`. Only keys listed with `envAllowed: true` work here. The program never gets the key. Its environment gets two variables per key: `<envName>` holds a placeholder (`orca-placeholder-send-through-<envName>_BASE_URL`), and `<envName>_BASE_URL` holds Orca's local gateway address, `http://127.0.0.1:<port>/<token>/<host>`, which stands for `https://<host>` (the key's first allowed host). Point the program's base URL at `<envName>_BASE_URL` and let it send the placeholder where it would send the key; Orca swaps in the real key on the way out. The command runs in your current folder with your stdin and stdout, and its exit code is passed through.
- A bot whose key is set to allow it without asking, with env allowed, gets the same two variables from the start of its run. Check with `ORCA keys list` rather than printing the environment.

Using `<envName>_BASE_URL`:

- Append the API path to it: `$WEATHER_KEY_BASE_URL/v1/weather?q=Seoul` goes to `https://api.weather.example/v1/weather?q=Seoul`. For another host on the key's `allowedHosts`, replace the last part of the address with that host.
- Most SDKs take a base URL option or variable (`base_url`, `baseURL`, `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, and so on); set it from `<envName>_BASE_URL` and pass `<envName>` as the API key.
- Orca removes whatever the program puts in the key's own header or query parameter and puts the real key there. The placeholder anywhere else goes out unchanged.
- The answer comes back as the API sent it, decoded, with any copy of the key replaced by `[redacted]`. Orca's own refusals carry the header `x-orca-key-gateway` and a JSON body `{"error":{"source":"orca-key-gateway","status":...,"detail":...}}`: 401 when the grant ended, 403 for `denied` or `host_not_allowed`, 405 for `method_not_allowed` (the key's `allowedMethods` apply here too), 413 for a body over 512 KiB, and 429 for `daily_limit_reached`.
- Each request counts as one use toward the key's `dailyLimit`; starting the program counts nothing. Past the limit, requests get 429 `daily_limit_reached` until midnight, and nobody is asked. Tell the user; they can raise the limit, or you can make the remaining calls with `ORCA http --key`, which asks them per call.
- The address works only while the program runs. Once it exits, or if it runs over 12 hours, requests get 401; run it again.
- A program that cannot change its base URL is not supported. Make its calls with `ORCA http --key` instead.
- A program that needs the key itself (keys it signs requests with locally, such as AWS SigV4 or HMAC secrets, or database passwords) is not supported, and `ORCA http --key` cannot do that work for it either. Stop and tell the user.

Rules for `ORCA http --key`:

- https only, and only to a host on the key's `allowedHosts`. Any other host returns `host_not_allowed`.
- Only the methods on the key's `allowedMethods` (a new key allows GET, HEAD and POST). Any other returns `method_not_allowed` before the user is asked; tell the user rather than trying another key.
- A key set to allow your bot without asking does so up to its `dailyLimit` uses a day (`usedToday` counts them; `null` means no limit). Past it the user confirms each further use that day, and when Orca cannot ask, the call returns `denied`. Every `http --key` call counts, and so does each request a program sends through `keys run` or a bot's gateway address.
- Redirects are not followed. A 3xx comes back as is; call the new URL yourself, and the same host check applies.
- Do not set the key's own header (or its query parameter) yourself; that request is refused. Other headers go in `--header 'Name: value'`, once per header.
- A body comes from `--data-stdin` or `--data-file <path>`, at most 512 KiB, never from the command line. Answers over 8 MiB return `too_large`; a request has 60 seconds. A binary answer comes back as base64 (`bodyEncoding: "base64"`); use `--output <file>` to save the bytes instead.

Statuses other than `ok`: `denied` (the user refused, or the key is not for agents), `no_key` (no key by that name; run `ORCA keys list`), `host_not_allowed`, `method_not_allowed`, `env_not_allowed` (`keys run` with a key not allowed for programs), `daily_limit_reached` (a program's request past the key's daily limit), `invalid_request`, `timeout`, `too_large`, `failed`. On `denied`, stop and tell the user; do not retry or look for the key elsewhere.

Unless the user set a key to allow your bot, the user confirms with Touch ID or a dialog, and the command waits for them: `ORCA http --key` asks for each call, and `ORCA keys run` asks once for each key when it starts, not for each request the program sends. Keys set to never are not listed. Paired and remote Orca clients, and shells that forward `orca` to the Orca host, cannot use keys.

Programs under `ORCA keys run` never hold the key, but any program running as the same user can read their environment, so the gateway address works for it too until the run ends. Run only code you and the user trust to use the key, and never print, save, or send the gateway address or the key yourself.
