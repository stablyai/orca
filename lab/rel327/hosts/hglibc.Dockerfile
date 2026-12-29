FROM ubuntu:18.04
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends openssh-server git procps curl ca-certificates python3 iproute2 >/dev/null && mkdir -p /run/sshd && useradd -m -s /bin/bash -u 1000 tester && chmod 700 /home/tester
COPY entry.sh /entry.sh
CMD ["/bin/sh", "/entry.sh"]
