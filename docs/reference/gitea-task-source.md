# Gitea and Forgejo tasks

Gitea Tasks extends the existing hosted pull-request integration with issue and
pull-request browsing for the selected repositories. It does not replace GitHub
or GitLab Tasks. Existing profiles keep their chosen task sources: enable Gitea
in Settings → Tasks, then connect a server from the Gitea card in Settings →
Integrations.

## Connect a server

Create a personal access token in the server's user settings. For the full Tasks
workflow, select `read:user`, `write:issue`, and `write:repository`. Repository
permission covers pull-request reviews, file contents, statuses, and merging;
issue permission covers issue creation, edits, labels, assignees, and comments.
Restrict the token to the repositories you need when the server supports that
choice. The server's normal repository and merge permissions still apply.

Enter the server's web URL and token in Orca. Orca accepts HTTP and HTTPS server
URLs; URLs with embedded credentials, query strings or fragments are rejected.
Prefer HTTPS. Over plain HTTP the token crosses the network unencrypted and
anyone who can observe that traffic can reuse it, so only use an `http://` URL
on an isolated network or behind an authenticated encrypted tunnel (a VPN such
as WireGuard or Tailscale, or an SSH tunnel). Tokens use Orca's encrypted
credential store, and a token that cannot be decrypted is reported on the card.

`ORCA_GITEA_TOKEN` and `ORCA_GITEA_API_BASE_URL` keep working and take
precedence over saved servers. With `ORCA_GITEA_API_BASE_URL` set, the
environment token only goes to that API's host. Without it, Orca keeps the
original hosted-review behavior and sends `ORCA_GITEA_TOKEN` to the API of
whichever Gitea repository is open, so a token meant for one server can reach
another. Set `ORCA_GITEA_API_BASE_URL` alongside the token, or connect servers
in Settings instead, when you work with more than one Gitea host.

## Where credentials apply

A saved token, or an environment token scoped by `ORCA_GITEA_API_BASE_URL`, is
only sent to the server it belongs to: a saved server matches a repository by
its remote host (an SSH remote, which names no port, matches the
saved server on the same hostname). Requests that carry a token never follow
redirects. Pull request reads and creation use the same credentials as Tasks.

Repository calls run on the machine that owns the repository: the desktop for
local and SSH-hosted repositories, or the paired Orca server for repositories
it hosts. Credentials must exist on that machine. The Settings card manages the
servers of the runtime the client runs on (the desktop app, or the server a web
client is paired to); a paired server can also use the environment variables.
A plain folder without a Gitea remote has no Gitea tasks.

Gitea documents the token scopes in its
[API authentication guide](https://docs.gitea.com/development/oauth2-provider/).
Forgejo installations may expose different permission labels depending on their
version. No administrator token is required.

## Review the workflow

1. Open Tasks, select Gitea and one or more repositories, and switch between
   All, Issues and PRs and the Open, Assigned to me, Created and Closed filters.
2. Open an issue, change its title, label, or assignee, and post a comment.
3. Start a workspace from the issue and check that it keeps the linked issue.
4. Open a pull request and inspect its description, comments, files, and checks.
   A failed resource displays an error without discarding successful resources.
   When the server's API exposes Actions runs (recent Gitea and Forgejo), Checks
   lists the workflow runs for the head commit. Expand a job to read its log, or
   re-run a job or a whole run; re-running needs the token's repository write
   permission. Older servers show the commit statuses only.
5. In the new-workspace composer, pick the Gitea tab (shown when a repo's remote
   is on a connected server), search by keyword and pick an issue or PR to link
   it to the new workspace.
6. Disconnect the server in Settings and reload Tasks.

On the phone, Tasks lists Gitea issues and pull requests with the same views and
filters. Tapping one opens its page: description, labels and assignees (issues),
commit statuses (pull requests) and the discussion, with a comment box, Close or
Reopen in the ⋯ menu, and Start workspace at the foot. The phone shows Gitea only
when its Orca host is new enough to serve that list; a host that predates the
item page sends the tap straight to the workspace form. Editing titles,
descriptions, labels and assignees, reviews and merges stay on the desktop and
web client.

## Link Gitea issues to a workspace

Pass a Gitea issue or pull request URL to `orca worktree create --reference`
or `orca reference add`, or pick "Gitea issue" or "Gitea PR" when adding a link
on a workspace card.

A self-hosted `/<owner>/<repo>/issues/<n>` URL looks the same as a GitHub
Enterprise one, so the CLI asks the Orca host whether that URL belongs to a
Gitea server it knows: one connected in Settings, or `ORCA_GITEA_API_BASE_URL`.
Installs under a subpath (`https://git.example.com/gitea/...`) match only their
own server, for issues and pull requests alike. Other `/pulls/<n>` URLs and
Codeberg links need no lookup. `orca reference remove` matches the URL against
the workspace's saved links, so it works after the server is disconnected.
