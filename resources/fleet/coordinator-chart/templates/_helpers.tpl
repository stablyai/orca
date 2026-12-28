{{- define "orca-coordinator.name" -}}
{{- if not (regexMatch "^[a-z0-9]([-a-z0-9]{0,38}[a-z0-9])?$" .Release.Name) -}}
{{- fail "release name: lowercase letters, digits and dashes, at most 40 characters" -}}
{{- end -}}
{{- .Release.Name -}}
{{- end }}

{{- define "orca-coordinator.labels" -}}
app.kubernetes.io/name: orca-coordinator
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version | replace "+" "_" }}
{{- end }}

{{- define "orca-coordinator.selector" -}}
app.kubernetes.io/name: orca-coordinator
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: coordinator
{{- end }}

{{- define "orca-coordinator.image" -}}
{{- $repo := required "image.repository is required" .Values.image.repository -}}
{{- if .Values.image.digest -}}
{{- if not (regexMatch "^sha256:[0-9a-f]{64}$" .Values.image.digest) -}}
{{- fail "image.digest must be sha256:<64 hex>" -}}
{{- end -}}
{{- printf "%s@%s" $repo .Values.image.digest -}}
{{- else -}}
{{- printf "%s:%s" $repo (.Values.image.tag | default .Chart.AppVersion | toString) -}}
{{- end -}}
{{- end }}

{{- define "orca-coordinator.address" -}}
{{- if not .Values.service.address -}}
{{- fail "service.address is required: the IP or DNS name clients dial" -}}
{{- end -}}
{{- $a := .Values.service.address -}}
{{- if not (or (regexMatch "^[0-9]{1,3}(\\.[0-9]{1,3}){3}$" $a) (contains ":" $a)) -}}
{{- fail "service.address must be an IP address: pool join links carry only private IPs, so a DNS name leaves the coordinator unable to make pools" -}}
{{- end -}}
{{- if and (contains ":" $a) (not (hasPrefix "[" $a)) -}}[{{ $a }}]{{- else -}}{{ $a }}{{- end -}}
{{- end }}

{{- define "orca-coordinator.pairingSecret" -}}
{{- .Values.pairing.existingSecret | default (printf "%s-pairing" (include "orca-coordinator.name" .)) -}}
{{- end }}

{{- define "orca-coordinator.checkHa" -}}
{{- if .Values.ha.enabled -}}
{{- range $k := list "endpoint" "bucket" "credentialsSecret" -}}
{{- if not (index $.Values.ha.s3 $k) -}}
{{- fail (printf "ha.s3.%s is required when ha.enabled" $k) -}}
{{- end -}}
{{- end -}}
{{- if lt (int .Values.ha.replicas) 2 -}}
{{- fail "ha.replicas must be at least 2" -}}
{{- end -}}
{{- /* A takeover clears userData, so worker turns archived there would be lost: they need a shared root. */ -}}
{{- $archive := false -}}
{{- range .Values.extraEnv -}}
{{- if and (eq .name "ORCA_SESSION_ARCHIVE_DIR") .value -}}{{- $archive = true -}}{{- end -}}
{{- end -}}
{{- if not $archive -}}
{{- fail "ha.enabled needs extraEnv ORCA_SESSION_ARCHIVE_DIR on a volume every replica mounts (extraVolumes): a takeover clears the local session archive" -}}
{{- end -}}
{{- else -}}
{{- /* A standby's volume may hold no current copy: an HA set never shrinks back to one replica in place. */ -}}
{{- $sts := lookup "apps/v1" "StatefulSet" .Release.Namespace .Release.Name -}}
{{- $containers := dig "spec" "template" "spec" "containers" list $sts -}}
{{- range $containers -}}
{{- if eq (get . "name") "ha" -}}
{{- fail "turning HA off is not supported in place: the leader's copy may live on another replica's volume. Keep ha.enabled=true, or install a new single coordinator." -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}
